/**
 * Secret chats on one site, for one signed-in device: the part the screens
 * use. It keeps the keyring and chats in the device's sealed store, talks to
 * the site's /api/e2e routes, and only ever sends the site sealed envelopes.
 *
 * Everything that touches a chat's ratchet runs one at a time, so two
 * messages can never be sealed with the same state.
 */
import { b64, fromUtf8, randomBytes, unb64, utf8, type Bytes } from "./bytes.js";
import { Keyring } from "./keyring.js";
import { pad, unpad } from "./padding.js";
import { CryptoError, open, seal } from "./primitives.js";
import { safetyNumber } from "./safety.js";
import { acceptSession, decryptMessage, encryptMessage, loadSession, startSession, storeSession, type Envelope, type StoredSession } from "./session.js";
import type { SealedStore } from "./store.js";
import { bundleFromWire, identityFromWire, type WireBundle, type WireIdentity } from "./wire.js";

/** Calls the site's API as the signed-in person; throws on an error answer. */
export type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** Moves sealed photos and videos to and from the site (they are too big for envelopes). */
export interface FileTransport {
  /** Keeps sealed bytes for the other device in a chat; returns the site's id for them. */
  upload(chatId: string, sealed: Uint8Array): Promise<string>;
  download(ref: string): Promise<Uint8Array>;
}

/** A transport over fetch, for the website (cookies) or the app (a bearer token). */
export function httpFiles(base: string, init: { headers?: Record<string, string>; credentials?: RequestCredentials } = {}): FileTransport {
  const go = async (path: string, extra: RequestInit) => {
    const res = await fetch(`${base}${path}`, { ...extra, credentials: init.credentials ?? "same-origin", headers: { ...init.headers, ...(extra.headers as Record<string, string>) } });
    if (!res.ok) {
      const data = res.headers.get("content-type")?.includes("json") ? await res.json().catch(() => null) : null;
      throw new Error(data?.error ?? `Request failed (${res.status})`);
    }
    return res;
  };
  return {
    async upload(chatId, sealed) {
      const res = await go(`/api/e2e/files?chat_id=${encodeURIComponent(chatId)}`, {
        method: "POST", body: sealed as Uint8Array<ArrayBuffer>, headers: { "Content-Type": "application/octet-stream" },
      });
      return ((await res.json()) as { id: string }).id;
    },
    async download(ref) {
      return new Uint8Array(await (await go(`/api/e2e/files/${encodeURIComponent(ref)}`, { method: "GET" })).arrayBuffer());
    },
  };
}

export interface PublicDevice { id: string; user_id: string; name: string; identity: WireIdentity; created_at: string }

interface ServerChat {
  id: string;
  with: string;
  started_by_me: boolean;
  state: "pending" | "active";
  device: PublicDevice | null;
  created_at: string;
}

interface ServerEnvelope { id: string; chat_id: string; from_device: string; envelope: Envelope; created_at: string }

/** A photo or video: where the site keeps it sealed, the key that opens it, and what it is. */
export interface SecretFile {
  ref: string;
  key: string;
  iv: string;
  mime: string;
  /** Size before sealing, in bytes. */
  size: number;
  name?: string;
  w?: number;
  h?: number;
}

/** The photos and videos secret chats take. */
export const SECRET_FILE_TYPES = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|quicktime|webm))$/;

const FILE_AD = utf8("NorthernLights_secret_file_v1");

/** What goes inside an envelope. Only the two devices ever see it. */
type Payload =
  | { t: "start" }
  | { t: "text"; id: string; body: string; at: string; ttl: number }
  | { t: "file"; id: string; file: SecretFile; body?: string; at: string; ttl: number }
  | { t: "screenshot"; id: string; at: string }
  | { t: "seen"; ids: string[] }
  | { t: "ttl"; seconds: number }
  | { t: "delete"; ids: string[] };

export interface SecretMessage {
  id: string;
  mine: boolean;
  /** Empty for a notice, such as a timer change. With a photo or video, its caption. */
  text: string;
  notice?: "ttl" | "undecryptable" | "screenshot";
  /** A photo or video. Its bytes are fetched with `fileData`. */
  file?: SecretFile & { state: "ready" | "waiting" | "failed" };
  at: string;
  /** Seconds the message lasts once read; 0 keeps it. */
  ttl: number;
  seen?: boolean;
  /** When it disappears, in ms since 1970, once the timer has started. */
  expiresAt?: number;
}

/** The disappearing timers people can pick, in seconds. */
export const TIMERS = [0, 5, 60, 3600, 86_400, 604_800];

export interface SecretChat {
  id: string;
  with: string;
  startedByMe: boolean;
  /** Offered to me and not yet accepted, offered by me and waiting, or under way. */
  state: "offered" | "waiting" | "active";
  ttl: number;
  messages: SecretMessage[];
  unread: number;
  createdAt: string;
  /** The other device, once known. */
  device?: { id: string; name: string; identity: WireIdentity };
}

interface StoredChat extends SecretChat {
  session?: StoredSession;
  /** While waiting: a session for each of their devices that was offered the chat. */
  pending?: Record<string, { session: StoredSession; device: PublicDevice }>;
  /** While offered: the first envelope, kept until it is accepted or declined. */
  offer?: ServerEnvelope;
}

export type Verification = "verified" | "unverified" | "changed";

const CHAT = "chat/";
const VERIFIED = "verified/";
const FILE = "file/";

const newId = () => globalThis.crypto.randomUUID();
const context = (chat: string, from: string, to: string) => `${chat}/${from}/${to}`;

export class SecretChats {
  private lock: Promise<unknown> = Promise.resolve();
  private keyring?: Keyring;
  private deviceId?: string;

  /**
   * `siteUrl` and `meId` name this person on this site, for safety numbers.
   * `store` is this site's part of the device's sealed store.
   */
  constructor(
    private api: Api, private store: SealedStore, private siteUrl: string, private meId: string, private deviceName: string,
    private files?: FileTransport,
  ) {}

  private fetching = new Map<string, Promise<Blob | null>>();

  /** Deletes the photos and videos of messages that are gone, here and (if still waiting) on the site. */
  private async dropFiles(messages: SecretMessage[]) {
    for (const m of messages) {
      if (!m.file) continue;
      await this.store.delete(`${FILE}${m.id}`);
      if (m.mine || m.file.state !== "ready") void this.api("DELETE", `/api/e2e/files/${encodeURIComponent(m.file.ref)}`).catch(() => undefined);
    }
  }

  /** Deletes a whole chat from this device, with its photos and videos. */
  private async drop(chat: StoredChat) {
    await this.dropFiles(chat.messages);
    await this.store.delete(`${CHAT}${chat.id}`);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  // ---- setting up -----------------------------------------------------------

  /** Whether secret chats are set up on this device for this site. Clears what is left from a removed device. */
  ready(): Promise<boolean> {
    return this.serial(async () => {
      const { device } = await this.api<{ device: { id: string; one_time: number; pq_one_time: number } | null }>("GET", "/api/e2e/device");
      if (!device) {
        if (await Keyring.exists(this.store)) await this.store.clear();
        return false;
      }
      if (!(await Keyring.exists(this.store))) return false;
      this.keyring ??= await Keyring.open(this.store);
      this.deviceId = device.id;
      const upload = await this.keyring.upload(this.deviceName, device);
      if (upload) await this.api("PUT", "/api/e2e/device", upload);
      return true;
    });
  }

  /** Sets up secret chats on this device: makes its keys and gives the site the public halves. */
  setUp(): Promise<void> {
    return this.serial(async () => {
      let { device } = await this.api<{ device: { id: string; one_time: number; pq_one_time: number } | null }>("GET", "/api/e2e/device");
      // Keys from an earlier sign-in on this device are of no use now; and
      // if this device's keys were lost here, the site's copy of the public
      // halves (and its chats) must go before new ones can be set up.
      if (!device) await this.store.clear();
      else if (!(await Keyring.exists(this.store))) {
        await this.api("DELETE", "/api/e2e/device");
        device = null;
      }
      this.keyring = await Keyring.open(this.store);
      const upload = await this.keyring.upload(this.deviceName, device);
      if (upload) device = (await this.api<{ device: { id: string; one_time: number; pq_one_time: number } }>("PUT", "/api/e2e/device", upload)).device;
      this.deviceId = device!.id;
    });
  }

  /** Removes secret chats from this device for good, on the site and here. */
  remove(): Promise<void> {
    return this.serial(async () => {
      await this.api("DELETE", "/api/e2e/device");
      await this.store.clear();
      this.keyring = undefined;
      this.deviceId = undefined;
    });
  }

  /** Deletes this site's secret chats from this device only, such as when signing out of the site. */
  forgetHere(): Promise<void> {
    return this.serial(async () => {
      await this.store.clear();
      this.keyring = undefined;
      this.deviceId = undefined;
    });
  }

  private me() {
    if (!this.keyring || !this.deviceId) throw new Error("Set up secret chats on this device first");
    return { ring: this.keyring, device: this.deviceId };
  }

  // ---- chats ----------------------------------------------------------------

  private load(id: string) {
    return this.store.get<StoredChat>(`${CHAT}${id}`);
  }

  private save(chat: StoredChat) {
    return this.store.put(`${CHAT}${chat.id}`, chat);
  }

  private async all(): Promise<StoredChat[]> {
    const names = await this.store.list(CHAT);
    return (await Promise.all(names.map((n) => this.store.get<StoredChat>(n)))).filter((c): c is StoredChat => !!c);
  }

  /** The chats on this device, newest activity first, without their keys. */
  async chats(): Promise<SecretChat[]> {
    const list = await this.all();
    const t = Date.now();
    return list.map(({ session: _s, pending: _p, offer: _o, ...c }) => ({ ...c, messages: c.messages.filter((m) => !m.expiresAt || m.expiresAt > t) }))
      .sort((a, b) => ((a.messages.at(-1)?.at ?? a.createdAt) < (b.messages.at(-1)?.at ?? b.createdAt) ? 1 : -1));
  }

  async chat(id: string): Promise<SecretChat | undefined> {
    return (await this.chats()).find((c) => c.id === id);
  }

  /**
   * Offers a secret chat to someone, on each device they have set up. The
   * first of their devices to accept gets it.
   */
  start(personId: string): Promise<string> {
    return this.serial(async () => {
      const { ring, device } = this.me();
      const devices = await this.api<PublicDevice[]>("GET", `/api/e2e/users/${encodeURIComponent(personId)}/devices`);
      if (!devices.length) throw new Error("They haven't set up secret chats yet");
      const id = newId();
      const pending: StoredChat["pending"] = {};
      const offers = [];
      for (const d of devices.slice(0, 20)) {
        const claimed = await this.api<{ device: PublicDevice; bundle: WireBundle }>("POST", `/api/e2e/devices/${encodeURIComponent(d.id)}/bundle`);
        // The keys must be the ones the device list showed, and signed by them (startSession checks the signatures).
        if (JSON.stringify(claimed.bundle.identity) !== JSON.stringify(d.identity)) continue;
        const session = startSession(ring.identity, bundleFromWire(claimed.bundle));
        const sealed = await encryptMessage(session, utf8(JSON.stringify({ t: "start" } satisfies Payload)), context(id, device, d.id));
        pending[d.id] = { session: storeSession(sealed.session), device: d };
        offers.push({ device_id: d.id, envelope: sealed.envelope });
      }
      if (!offers.length) throw new Error("They haven't set up secret chats yet");
      await this.api("POST", "/api/e2e/chats", { id, peer_id: personId, offers });
      await this.save({ id, with: personId, startedByMe: true, state: "waiting", ttl: 0, messages: [], unread: 0, createdAt: new Date().toISOString(), pending });
      return id;
    });
  }

  /** Accepts a chat offered to this device. */
  accept(id: string): Promise<void> {
    return this.serial(async () => {
      const { ring, device } = this.me();
      const chat = await this.load(id);
      if (!chat?.offer) throw new Error("Chat not found");
      const offer = chat.offer;
      const opened = await acceptSession(ring, offer.envelope, context(id, offer.from_device, device));
      try {
        await this.api("POST", `/api/e2e/chats/${encodeURIComponent(id)}/accept`);
      } catch (err) {
        await this.store.delete(`${CHAT}${id}`);
        throw err;
      }
      await ring.used(opened.used);
      const peer = opened.session.peer;
      await this.save({
        ...chat, offer: undefined, state: "active", unread: 0, session: storeSession(opened.session),
        device: { id: offer.from_device, name: chat.device?.name ?? "", identity: { sign: b64(peer.sign), dh: b64(peer.dh), binding: b64(peer.binding) } },
      });
      await this.api("POST", "/api/e2e/envelopes/ack", { ids: [offer.id] });
    });
  }

  /** Turns down an offer, or ends a chat, for both people. */
  end(id: string): Promise<void> {
    return this.serial(async () => {
      await this.api("DELETE", `/api/e2e/chats/${encodeURIComponent(id)}`).catch(() => undefined);
      const chat = await this.load(id);
      if (chat) await this.drop(chat);
    });
  }

  private async seal(chat: StoredChat, payload: Payload) {
    const { device } = this.me();
    if (chat.state !== "active" || !chat.session || !chat.device) throw new Error("Waiting for them to accept");
    const sealed = await encryptMessage(loadSession(chat.session), utf8(JSON.stringify(payload)), context(chat.id, device, chat.device.id));
    chat.session = storeSession(sealed.session);
    // Saved before sending: a message the site never got only wastes a key, but reusing one would be unsafe.
    await this.save(chat);
    await this.api("POST", "/api/e2e/envelopes", { chat_id: chat.id, envelope: sealed.envelope });
  }

  send(id: string, text: string): Promise<SecretMessage> {
    return this.serial(async () => {
      const chat = await this.load(id);
      if (!chat) throw new Error("Chat not found");
      const message: SecretMessage = { id: newId(), mine: true, text, at: new Date().toISOString(), ttl: chat.ttl };
      await this.seal(chat, { t: "text", id: message.id, body: text, at: message.at, ttl: message.ttl });
      chat.messages.push(message);
      await this.save(chat);
      return message;
    });
  }

  /**
   * Sends a photo or video. It is sealed here with a key of its own (and
   * padded, so its size only shows roughly); the site keeps the sealed bytes
   * until the other device has them, and the key goes in the envelope.
   * Callers strip location and other metadata from photos first.
   */
  async sendFile(id: string, bytes: Uint8Array, meta: { mime: string; name?: string; w?: number; h?: number }, caption = ""): Promise<SecretMessage> {
    if (!this.files) throw new Error("Photos can't be sent from here");
    if (!SECRET_FILE_TYPES.test(meta.mime)) throw new Error("Only photos and videos can be sent");
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const sealed = await seal(key, iv, pad(bytes), FILE_AD);
    const chat = await this.load(id);
    if (!chat || chat.state !== "active") throw new Error("Waiting for them to accept");
    const ref = await this.files.upload(id, sealed);
    return this.serial(async () => {
      const chat = await this.load(id);
      if (!chat) throw new Error("Chat not found");
      const file: SecretFile = { ref, key: b64(key), iv: b64(iv), mime: meta.mime, size: bytes.length, name: meta.name, w: meta.w, h: meta.h };
      const message: SecretMessage = { id: newId(), mine: true, text: caption, at: new Date().toISOString(), ttl: chat.ttl, file: { ...file, state: "ready" } };
      await this.store.putBytes(`${FILE}${message.id}`, bytes);
      await this.seal(chat, { t: "file", id: message.id, file, body: caption || undefined, at: message.at, ttl: message.ttl });
      chat.messages.push(message);
      await this.save(chat);
      return message;
    });
  }

  /**
   * A photo or video's bytes, fetched from the site and opened the first
   * time. Once this device has it, the site's sealed copy is deleted.
   */
  fileData(id: string, messageId: string): Promise<Blob | null> {
    const k = `${id}/${messageId}`;
    let p = this.fetching.get(k);
    if (!p) {
      p = this.openFile(id, messageId).finally(() => this.fetching.delete(k));
      this.fetching.set(k, p);
    }
    return p;
  }

  private async openFile(id: string, messageId: string): Promise<Blob | null> {
    const chat = await this.load(id);
    const m = chat?.messages.find((x) => x.id === messageId);
    if (!m?.file) return null;
    const have = await this.store.getBytes(`${FILE}${m.id}`);
    if (have) return new Blob([have as Uint8Array<ArrayBuffer>], { type: m.file.mime });
    if (m.mine || m.file.state === "failed" || !this.files) return null;
    let bytes: Uint8Array;
    try {
      const sealed = await this.files.download(m.file.ref);
      bytes = unpad(await open(unb64(m.file.key), unb64(m.file.iv), sealed as Bytes, FILE_AD));
    } catch (err) {
      if (!(err instanceof CryptoError)) throw err;
      await this.setFileState(id, messageId, "failed");
      return null;
    }
    // Still wanted? It may have been deleted or have disappeared meanwhile.
    const kept = await this.serial(async () => {
      const now = await this.load(id);
      const msg = now?.messages.find((x) => x.id === messageId);
      if (!now || !msg?.file) return false;
      await this.store.putBytes(`${FILE}${messageId}`, bytes);
      msg.file.state = "ready";
      await this.save(now);
      return true;
    });
    await this.api("DELETE", `/api/e2e/files/${encodeURIComponent(m.file.ref)}`).catch(() => undefined);
    return kept ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: m.file.mime }) : null;
  }

  private setFileState(id: string, messageId: string, state: "ready" | "waiting" | "failed") {
    return this.serial(async () => {
      const chat = await this.load(id);
      const msg = chat?.messages.find((x) => x.id === messageId);
      if (!chat || !msg?.file) return;
      msg.file.state = state;
      await this.save(chat);
    });
  }

  /** Tells the other person that a screenshot of the chat was taken on this device. */
  screenshotTaken(id: string): Promise<void> {
    return this.serial(async () => {
      const chat = await this.load(id);
      if (!chat || chat.state !== "active") return;
      const message: SecretMessage = { id: newId(), mine: true, text: "", notice: "screenshot", at: new Date().toISOString(), ttl: 0 };
      await this.seal(chat, { t: "screenshot", id: message.id, at: message.at });
      chat.messages.push(message);
      await this.save(chat);
    });
  }

  /** Sets the disappearing timer for new messages, for both people. */
  setTimer(id: string, seconds: number): Promise<void> {
    if (!TIMERS.includes(seconds)) throw new Error("Pick one of the timers");
    return this.serial(async () => {
      const chat = await this.load(id);
      if (!chat) throw new Error("Chat not found");
      await this.seal(chat, { t: "ttl", seconds });
      chat.ttl = seconds;
      chat.messages.push({ id: newId(), mine: true, text: "", notice: "ttl", at: new Date().toISOString(), ttl: seconds });
      await this.save(chat);
    });
  }

  /** Deletes messages on both devices. */
  deleteMessages(id: string, ids: string[]): Promise<void> {
    return this.serial(async () => {
      const chat = await this.load(id);
      if (!chat) return;
      if (chat.state === "active") await this.seal(chat, { t: "delete", ids });
      await this.dropFiles(chat.messages.filter((m) => ids.includes(m.id)));
      chat.messages = chat.messages.filter((m) => !ids.includes(m.id));
      await this.save(chat);
    });
  }

  /** The chat is on screen: its messages count as read, and their timers start on both sides. */
  markSeen(id: string): Promise<void> {
    return this.serial(async () => {
      const chat = await this.load(id);
      if (!chat) return;
      const t = Date.now();
      const fresh = chat.messages.filter((m) => !m.mine && !m.seen && !m.notice);
      if (!fresh.length && !chat.unread) return;
      for (const m of fresh) {
        m.seen = true;
        if (m.ttl) m.expiresAt = t + m.ttl * 1000;
      }
      chat.unread = 0;
      await this.save(chat);
      if (fresh.length && chat.state === "active") await this.seal(chat, { t: "seen", ids: fresh.map((m) => m.id) });
    });
  }

  // ---- receiving ------------------------------------------------------------

  /** Catches up with the site: new offers, accepted chats, ended chats and new messages. */
  sync(): Promise<void> {
    return this.serial(async () => {
      const { device } = this.me();
      const server = await this.api<ServerChat[]>("GET", "/api/e2e/chats");
      const byId = new Map(server.map((c) => [c.id, c]));
      for (const chat of await this.all()) {
        const s = byId.get(chat.id);
        // Ended by the other person, or by one of their devices going away.
        if (!s) {
          await this.drop(chat);
          continue;
        }
        if (chat.state === "waiting" && s.state === "active" && s.device) {
          const picked = chat.pending?.[s.device.id];
          if (!picked) {
            await this.api("DELETE", `/api/e2e/chats/${encodeURIComponent(chat.id)}`).catch(() => undefined);
            await this.drop(chat);
            continue;
          }
          await this.save({
            ...chat, state: "active", session: picked.session, pending: undefined,
            device: { id: picked.device.id, name: picked.device.name, identity: picked.device.identity },
          });
        }
      }

      const envelopes = await this.api<ServerEnvelope[]>("GET", "/api/e2e/envelopes");
      const done: string[] = [];
      for (const e of envelopes) {
        const chat = await this.load(e.chat_id);
        const s = byId.get(e.chat_id);
        if (!chat) {
          if (s && !s.started_by_me && s.state === "pending" && e.envelope.init) {
            // An offer: kept, and left on the site until it is accepted or declined.
            await this.save({
              id: e.chat_id, with: s.with, startedByMe: false, state: "offered", ttl: 0, messages: [], unread: 1, createdAt: e.created_at, offer: e,
              device: s.device ? { id: s.device.id, name: s.device.name, identity: s.device.identity } : undefined,
            });
          } else if (!s) done.push(e.id);
          continue;
        }
        if (chat.state === "offered") continue;
        if (chat.state !== "active" || !chat.session || !chat.device || e.from_device !== chat.device.id) {
          done.push(e.id);
          continue;
        }
        try {
          const opened = await decryptMessage(loadSession(chat.session), e.envelope, context(chat.id, e.from_device, device));
          chat.session = storeSession(opened.session);
          await this.apply(chat, JSON.parse(fromUtf8(opened.plaintext)) as Payload, e.created_at);
        } catch (err) {
          if (!(err instanceof CryptoError) && !(err instanceof SyntaxError)) throw err;
          chat.messages.push({ id: e.id, mine: false, text: "", notice: "undecryptable", at: e.created_at, ttl: 0 });
        }
        await this.save(chat);
        done.push(e.id);
      }
      if (done.length) await this.api("POST", "/api/e2e/envelopes/ack", { ids: done });

      const t = Date.now();
      for (const chat of await this.all()) {
        const left = chat.messages.filter((m) => !m.expiresAt || m.expiresAt > t);
        if (left.length !== chat.messages.length) {
          await this.dropFiles(chat.messages.filter((m) => !left.includes(m)));
          await this.save({ ...chat, messages: left });
        }
      }
    });
  }

  private async apply(chat: StoredChat, p: Payload, at: string) {
    switch (p.t) {
      case "text":
        if (typeof p.body !== "string" || chat.messages.some((m) => m.id === p.id)) return;
        chat.messages.push({ id: String(p.id), mine: false, text: p.body, at: String(p.at ?? at), ttl: TIMERS.includes(p.ttl) ? p.ttl : 0 });
        chat.unread++;
        return;
      case "file": {
        const f = p.file as Partial<SecretFile> | undefined;
        if (!f || chat.messages.some((m) => m.id === p.id)) return;
        if (typeof f.ref !== "string" || typeof f.key !== "string" || typeof f.iv !== "string" || typeof f.mime !== "string" || !SECRET_FILE_TYPES.test(f.mime)) return;
        const file: SecretFile = {
          ref: f.ref, key: f.key, iv: f.iv, mime: f.mime, size: Number(f.size) || 0,
          name: typeof f.name === "string" ? f.name.slice(0, 200) : undefined,
          w: Number(f.w) || undefined, h: Number(f.h) || undefined,
        };
        chat.messages.push({
          id: String(p.id), mine: false, text: typeof p.body === "string" ? p.body : "", at: String(p.at ?? at),
          ttl: TIMERS.includes(p.ttl) ? p.ttl : 0, file: { ...file, state: "waiting" },
        });
        chat.unread++;
        return;
      }
      case "screenshot":
        if (chat.messages.some((m) => m.id === p.id)) return;
        chat.messages.push({ id: String(p.id), mine: false, text: "", notice: "screenshot", at: String(p.at ?? at), ttl: 0 });
        return;
      case "seen": {
        const t = Date.now();
        for (const m of chat.messages) {
          if (m.mine && p.ids.includes(m.id) && !m.seen) {
            m.seen = true;
            if (m.ttl) m.expiresAt = t + m.ttl * 1000;
          }
        }
        return;
      }
      case "ttl":
        if (!TIMERS.includes(p.seconds)) return;
        chat.ttl = p.seconds;
        chat.messages.push({ id: newId(), mine: false, text: "", notice: "ttl", at, ttl: p.seconds });
        return;
      case "delete":
        await this.dropFiles(chat.messages.filter((m) => p.ids.includes(m.id)));
        chat.messages = chat.messages.filter((m) => !p.ids.includes(m.id));
        return;
      default:
        return;
    }
  }

  // ---- verifying ------------------------------------------------------------

  /** The 60 digits both people see, in twelve groups. */
  async safetyNumber(id: string): Promise<string[]> {
    const { ring } = this.me();
    const chat = await this.load(id);
    if (!chat?.device) throw new Error("Waiting for them to accept");
    return safetyNumber(
      { identity: ring.identity.public, stableId: `${this.siteUrl}/${this.meId}` },
      { identity: identityFromWire(chat.device.identity), stableId: `${this.siteUrl}/${chat.with}` },
    );
  }

  /** Remembers that the two people compared safety numbers. */
  async markVerified(id: string): Promise<void> {
    const chat = await this.load(id);
    if (!chat?.device) return;
    await this.store.put(`${VERIFIED}${chat.with}`, [chat.device.identity.sign]);
  }

  /** Whether this chat's key is one the person verified before, or a different one. */
  async verification(id: string): Promise<Verification> {
    const chat = await this.load(id);
    if (!chat?.device) return "unverified";
    const known = await this.store.get<string[]>(`${VERIFIED}${chat.with}`);
    if (!known) return "unverified";
    return known.includes(chat.device.identity.sign) ? "verified" : "changed";
  }
}
