import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { Readable } from "node:stream";
import { randomInt } from "node:crypto";
import { backupsEncrypted, createBackup } from "../backup.js";
import { checkEncryption } from "../encryption.js";
import type { Storage } from "../storage.js";
import { clearTwoStep } from "./twostep.js";
import { SIGNUP_MODES } from "./auth.js";
import { homeSchema, parseJson, professionalSchema, themeSchema } from "../appearance.js";
import { newToken, requireAdmin, resetExpiry, type AppEnv } from "../auth.js";
import { now, type DB } from "../db/index.js";
import { publish } from "../events.js";
import { fromAddress, mailSettingsSchema, mailSource, sendMail, siteMailSettings, transportFor } from "../mail.js";
import { profile } from "../serialize.js";
import { appUrl, siteUrl } from "../url.js";
import { fileUrlSchema as fileUrl } from "../signing.js";
import { previewProtection, canResize } from "../images.js";
import { forBrowser, forgetProtection, parseProtection, protectionFor, protectionSchema, siteProtection } from "../protection.js";
import { callService, queueAllPoison } from "../poison.js";
import { findMark, photoMark } from "../hiddenmark.js";
import { dropAllProtected } from "./files.js";
import { memoryNow, readServerLog } from "../serverlog.js";
import { cardInput, cardVersion, homePhoto, renderCard, shareCardSchema } from "../card.js";

const text = (max: number) => z.string().trim().max(max).nullable().optional();

/** Checks mail settings from the form. An empty password keeps the saved one. */
async function withSavedPassword(db: DB, input: unknown) {
  const settings = mailSettingsSchema.parse(input);
  if (!settings.pass) settings.pass = (await siteMailSettings(db)).settings?.pass ?? "";
  return settings;
}

/** The last test of a poisoning service, see POST /protection/poison-test. */
let poisonTest: { running: boolean; ok: boolean; error: string | null; seconds: number } = { running: false, ok: false, error: null, seconds: 0 };

/** The admin requests the app may make too: members and reports. See requireAdmin. */
const APP_ADMIN: [method: string, path: RegExp][] = [
  ["GET", /^\/api\/admin\/(members|reports)$/],
  ["PATCH", /^\/api\/admin\/members\/[^/]+$/],
  ["DELETE", /^\/api\/admin\/members\/[^/]+$/],
  ["POST", /^\/api\/admin\/reports\/[^/]+\/resolve$/],
];
export const inApp = (method: string, path: string) => APP_ADMIN.some(([m, p]) => m === method && p.test(path));

export const adminRoutes = (storage: Storage) => new Hono<AppEnv>()
  .use(async (c, next) => {
    requireAdmin(c, { app: inApp(c.req.method, c.req.path) });
    await next();
  })

  // The whole site in one file. It holds password hashes and private posts, so
  // it is for the website only, like the rest of the admin pages.
  .get("/backup", (c) => {
    const day = now().slice(0, 10);
    // With encryption at rest the backup is encrypted with ENCRYPTION_KEY (docs/encryption.md).
    const encrypted = backupsEncrypted(c.get("db"));
    return new Response(Readable.toWeb(createBackup(c.get("db"), storage)) as ReadableStream, {
      headers: {
        "content-type": encrypted ? "application/octet-stream" : "application/gzip",
        "content-disposition": `attachment; filename="northern-lights-backup-${day}.tar.gz${encrypted ? ".enc" : ""}"`,
        "cache-control": "no-store",
      },
    });
  })

  // Only the fields sent are changed.
  .put("/site", async (c) => {
    const body = z.object({
      site_name: z.string().trim().min(1, "The site needs a name").max(200).optional(),
      tagline: text(500),
      about: text(20_000),
      hero_image_url: fileUrl.nullable().optional(),
      logo_url: fileUrl.nullable().optional(),
      contact_email: text(320),
      footer_text: text(500),
      language: z.string().regex(/^[a-z]{2}$/).or(z.literal("")).nullable().optional(),
      show_credit: z.boolean().optional(),
      show_get_your_own: z.boolean().optional(),
      signup_mode: z.enum(SIGNUP_MODES).optional(),
      members_can_invite: z.boolean().optional(),
    }).parse(await c.req.json());
    const { show_credit, show_get_your_own, members_can_invite, ...fields } = body;
    const set: Record<string, string | number | null> = { updated_at: now() };
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) set[key] = value || null;
    if (show_credit !== undefined) set.show_credit = show_credit ? 1 : 0;
    if (show_get_your_own !== undefined) set.show_get_your_own = show_get_your_own ? 1 : 0;
    if (members_can_invite !== undefined) set.members_can_invite = members_can_invite ? 1 : 0;
    await c.get("db").updateTable("site_settings").set(set).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  // The share card: a picture and link preview for posting on other feeds (server/card.ts).
  .get("/share-card", async (c) => {
    const db = c.get("db");
    const host = new URL(siteUrl(c)).host;
    const input = await cardInput(db, host);
    const s = await db.selectFrom("site_settings").select(["share_card", "signup_mode", "hero_image_url", "home"]).executeTakeFirstOrThrow();
    return c.json({
      card: input.card,
      site_name: input.siteName,
      tagline: input.tagline,
      home_photo: homePhoto(s),
      saved: s.share_card !== null,
      version: cardVersion(input),
      site_url: siteUrl(c),
      signup_mode: s.signup_mode,
    });
  })

  .put("/share-card", async (c) => {
    const card = shareCardSchema.parse(await c.req.json());
    if (card.photo === "custom" && !card.image_url) throw new HTTPException(400, { message: "Choose a photo for the card" });
    await c.get("db").updateTable("site_settings").set({ share_card: JSON.stringify(card), updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true, version: cardVersion(await cardInput(c.get("db"), new URL(siteUrl(c)).host)) });
  })

  // The card as it would look with these settings, before they are saved.
  .post("/share-card/preview", async (c) => {
    const card = shareCardSchema.parse(await c.req.json());
    const png = await renderCard(storage, await cardInput(c.get("db"), new URL(siteUrl(c)).host, card));
    return c.body(new Uint8Array(png), 200, { "content-type": "image/png", "cache-control": "no-store" });
  })

  // Watermark and "no AI training" settings for photos (server/protection.ts).
  .get("/protection", async (c) => {
    const s = await c.get("db").selectFrom("site_settings").select("image_protection").executeTakeFirst();
    const counts = await c.get("db").selectFrom("files")
      .select((eb) => [eb.fn.countAll<number | string>().as("photos"), eb.fn.sum<number | string | null>(eb.case().when("poisoned_size", ">", 0).then(1).else(0).end()).as("poisoned")])
      .where("mime", "in", ["image/jpeg", "image/png", "image/webp", "image/avif"]).executeTakeFirst();
    return c.json({ ...forBrowser(parseProtection(s?.image_protection)), photos: Number(counts?.photos ?? 0), poisoned: Number(counts?.poisoned ?? 0) });
  })

  // An empty token keeps the saved one, like the email password.
  .put("/protection", async (c) => {
    const db = c.get("db");
    const settings = protectionSchema.parse(await c.req.json());
    const before = await db.selectFrom("site_settings").select("image_protection").executeTakeFirst();
    const old = parseProtection(before?.image_protection);
    if (!settings.poison.token && settings.poison.url === old.poison.url) settings.poison.token = old.poison.token;
    // The site's number in hidden watermarks never changes once picked, so older photos still read as this site's.
    const markSite = old.mark_site ?? (settings.hidden ? randomInt(4096) : undefined);
    const value = JSON.stringify({ ...settings, ...(markSite === undefined ? {} : { mark_site: markSite }) });
    await db.updateTable("site_settings").set({ image_protection: value, updated_at: now() }).where("id", "=", 1).execute();
    forgetProtection(db);
    // Copies made with the old settings go; each photo gets new ones the next time it is viewed.
    if (JSON.stringify(old) !== JSON.stringify(parseProtection(value))) {
      void dropAllProtected(db, storage).catch((err) => console.warn("[protection] couldn't remove old copies:", err?.message ?? err));
    }
    if (settings.poison.enabled) void queueAllPoison(db, storage).catch(() => undefined);
    return c.json({ ok: true });
  })

  // Sends a small made-up picture to the poisoning service in the form, to
  // check the address and token before saving. A GPU can take minutes, so
  // this answers at once and the page asks GET for the result.
  .post("/protection/poison-test", async (c) => {
    const db = c.get("db");
    const body = z.object({ url: z.string().trim().url().max(500), token: z.string().max(500) }).parse(await c.req.json());
    const saved = parseProtection((await db.selectFrom("site_settings").select("image_protection").executeTakeFirst())?.image_protection);
    const token = body.token || (body.url === saved.poison.url ? saved.poison.token : "");
    const started = Date.now();
    poisonTest = { running: true, ok: false, error: null, seconds: 0 };
    void (async () => {
      const { default: sharp } = await import("sharp");
      const sample = await sharp({ create: { width: 512, height: 512, channels: 3, background: { r: 40, g: 120, b: 110 } } }).png().toBuffer();
      await callService(body.url, token, sample, "image/png");
    })().then(
      () => (poisonTest = { running: false, ok: true, error: null, seconds: Math.round((Date.now() - started) / 1000) }),
      (err) => (poisonTest = { running: false, ok: false, error: (err as Error)?.message ?? String(err), seconds: Math.round((Date.now() - started) / 1000) }),
    );
    return c.json(poisonTest, 202);
  })

  .get("/protection/poison-test", (c) => c.json(poisonTest))

  // Reads the hidden watermark of a photo an admin found somewhere, and says
  // whether it came from this site and from which post or album.
  .post("/protection/check", async (c) => {
    const db = c.get("db");
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) throw new HTTPException(400, { message: "No file uploaded" });
    if (file.size > 60 * 1024 * 1024) throw new HTTPException(413, { message: `${file.name} is too large` });
    const { default: sharp } = await import("sharp");
    const data = Buffer.from(await file.arrayBuffer());
    if (!(await sharp(data, { failOn: "none" }).metadata().catch(() => null))?.width) {
      throw new HTTPException(415, { message: `${file.name}: only photos and videos are allowed` });
    }
    const { mark, confidence } = await findMark(sharp, data);
    const site = parseProtection((await db.selectFrom("site_settings").select("image_protection").executeTakeFirst())?.image_protection);
    if (!mark) return c.json({ found: false, ours: false, confidence });
    if (mark.site !== site.mark_site) return c.json({ found: true, ours: false, confidence });
    // Which stored photo has this number.
    const files = await db.selectFrom("files").select(["key", "owner_id", "created_at"]).where("mime", "like", "image/%").execute();
    const hit = files.find((f) => photoMark(f.key) === mark.photo);
    if (!hit) return c.json({ found: true, ours: true, confidence, photo: null });
    const url = `/files/${hit.key}`;
    const post = await db.selectFrom("posts").select(["id", "created_at", "is_public"]).where("media_urls", "like", `%"${url}"%`).executeTakeFirst();
    const media = await db.selectFrom("media").select("album_id").where("url", "=", url).executeTakeFirst();
    const owner = hit.owner_id ? await db.selectFrom("users").select(["first_name", "last_name", "display_name"]).where("id", "=", hit.owner_id).executeTakeFirst() : undefined;
    return c.json({
      found: true, ours: true, confidence,
      photo: {
        url, uploaded_at: hit.created_at,
        posted_by: owner ? owner.display_name || `${owner.first_name} ${owner.last_name}`.trim() : null,
        post_id: post?.id ?? null, album_id: media?.album_id ?? null,
      },
    });
  })

  // How a photo looks with the settings in the form, saved or not: the newest
  // photo on the site, or a plain picture when there is none yet.
  .post("/protection/preview", async (c) => {
    const db = c.get("db");
    const settings = protectionSchema.parse(await c.req.json());
    const site = { ...(await siteProtection(db)), ...settings };
    const latest = await db.selectFrom("files").select(["key", "mime"]).where("mime", "like", "image/%")
      .orderBy("created_at", "desc").limit(20).execute();
    const photo = latest.find((f) => canResize(f.mime));
    const stream = photo ? await storage.get(photo.key) : null;
    const data = stream ? Buffer.from(await new Response(stream).arrayBuffer()) : null;
    const out = await previewProtection(data, await protectionFor(site, storage));
    if (!out) throw new HTTPException(501, { message: "This server can't process photos" });
    return new Response(new Uint8Array(out), { headers: { "content-type": "image/webp", "cache-control": "no-store" } });
  })

  // Whether visitors get post-quantum encryption: the server connects to its
  // own public address like a current browser and reports the key exchange.
  .get("/encryption", async (c) => c.json(await checkEncryption(siteUrl(c))))

  // The server's log (server/serverlog.ts), newest last.
  .get("/logs", (c) => c.json({ lines: readServerLog(Number(c.req.query("lines")) || 300), memory: memoryNow() }))

  // Email settings. The password is never sent back, only whether one is saved.
  .get("/mail", async (c) => {
    const source = await mailSource(c.get("db"));
    const { settings } = await siteMailSettings(c.get("db"));
    const { pass, ...rest } = settings ?? { pass: "" };
    return c.json({ source, settings: settings ? rest : null, has_password: Boolean(pass) });
  })

  .put("/mail", async (c) => {
    const db = c.get("db");
    const settings = await withSavedPassword(db, await c.req.json());
    await db.updateTable("site_settings").set({ mail: JSON.stringify(settings), updated_at: now() })
      .where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  .delete("/mail", async (c) => {
    await c.get("db").updateTable("site_settings").set({ mail: null, updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  // Sends a test email to the admin with the settings in the form (saved or
  // not), so they can check them before saving. With SMTP_URL set, tests that.
  .post("/mail/test", async (c) => {
    const admin = requireAdmin(c);
    const db = c.get("db");
    const { siteName } = await siteMailSettings(db);
    const body = await c.req.json().catch(() => null);
    let sent: Promise<unknown>;
    const message = {
      to: admin.email,
      subject: `Test email from ${siteName}`,
      text: `It works! ${siteName} can send email, so invitations and password resets will now be emailed.\n`,
    };
    if (await mailSource(db) === "env") {
      sent = sendMail(db, message.to, message.subject, message.text).then((ok) => {
        if (!ok) throw new Error("Sending failed. Check SMTP_URL and the server log.");
      });
    } else {
      const settings = await withSavedPassword(db, body);
      sent = transportFor(settings).sendMail({ ...message, from: fromAddress(settings, siteName) });
    }
    try {
      await sent;
    } catch (err) {
      throw new HTTPException(502, { message: `The test email couldn't be sent: ${err instanceof Error ? err.message : err}` });
    }
    return c.json({ ok: true, to: admin.email });
  })

  .put("/theme", async (c) => {
    const theme = themeSchema.parse(await c.req.json());
    await c.get("db").updateTable("site_settings").set({ theme: JSON.stringify(theme), updated_at: now() })
      .where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  .put("/home", async (c) => {
    const home = homeSchema.parse(await c.req.json());
    const json = JSON.stringify(home);
    if (json.length > 200_000) throw new HTTPException(413, { message: "The home page is too large" });
    await c.get("db").updateTable("site_settings").set({ home: json, updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  // Back to the starter layout.
  .delete("/home", async (c) => {
    await c.get("db").updateTable("site_settings").set({ home: null, updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  // The professional page, also while it is still hidden from visitors.
  .get("/professional", async (c) => {
    const s = await c.get("db").selectFrom("site_settings").select("professional").executeTakeFirstOrThrow();
    return c.json(parseJson(s.professional));
  })

  .put("/professional", async (c) => {
    const page = professionalSchema.parse(await c.req.json());
    const json = JSON.stringify(page);
    if (json.length > 200_000) throw new HTTPException(413, { message: "The professional page is too large" });
    await c.get("db").updateTable("site_settings").set({ professional: json, updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  .delete("/professional", async (c) => {
    await c.get("db").updateTable("site_settings").set({ professional: null, updated_at: now() }).where("id", "=", 1).execute();
    return c.json({ ok: true });
  })

  .get("/members", async (c) => {
    const rows = await c.get("db").selectFrom("users").selectAll().orderBy("created_at").execute();
    // `pending`: asked to join with a shared link and waits for a yes (restore) or no (remove).
    return c.json(rows.map((u) => ({ ...profile(u), pending: Boolean(u.pending), join_note: u.pending ? u.join_note : null, two_step: Boolean(u.totp_enabled) })));
  })

  .patch("/members/:id", async (c) => {
    const admin = requireAdmin(c, { app: true });
    const id = c.req.param("id");
    if (id === admin.id) throw new HTTPException(400, { message: "You can't change your own role here" });
    const body = z.object({ is_admin: z.boolean().optional(), is_active: z.boolean().optional() }).parse(await c.req.json());
    const db = c.get("db");
    const was = await db.selectFrom("users").select(["email", "pending"]).where("id", "=", id).executeTakeFirst();
    if (!was) throw new HTTPException(404, { message: "Member not found" });
    await db.updateTable("users").set({
      ...(body.is_admin !== undefined && { is_admin: body.is_admin ? 1 : 0 }),
      ...(body.is_active !== undefined && { is_active: body.is_active ? 1 : 0 }),
      // Making a waiting person active is the approval.
      ...(body.is_active && { pending: 0 }),
      updated_at: now(),
    }).where("id", "=", id).execute();
    if (was.pending && body.is_active) {
      const { siteName } = await siteMailSettings(db);
      void sendMail(db, was.email, `You're in: welcome to ${siteName}`,
        `Your request to join ${siteName} was approved. Sign in here with the password you chose:\n${siteUrl(c)}/login\n`);
    }
    if (body.is_active === false) await db.deleteFrom("sessions").where("user_id", "=", id).execute();
    return c.json({ ok: true });
  })

  .delete("/members/:id", async (c) => {
    const admin = requireAdmin(c, { app: true });
    const id = c.req.param("id");
    if (id === admin.id) throw new HTTPException(400, { message: "You can't remove yourself" });
    await c.get("db").deleteFrom("users").where("id", "=", id).execute();
    publish({ type: "posts" });
    return c.json({ ok: true });
  })

  // For a member who lost their phone and their recovery codes.
  .post("/members/:id/two-step-off", async (c) => {
    await clearTwoStep(c.get("db"), c.req.param("id"));
    return c.json({ ok: true });
  })

  // For home servers without email: an admin makes a reset link and passes it on.
  .post("/members/:id/reset-link", async (c) => {
    const db = c.get("db");
    const user = await db.selectFrom("users").select("id").where("id", "=", c.req.param("id")).executeTakeFirst();
    if (!user) throw new HTTPException(404, { message: "Member not found" });
    const { token, hash } = newToken();
    await db.insertInto("password_resets")
      .values({ token_hash: hash, user_id: user.id, expires_at: resetExpiry(), created_at: now() }).execute();
    return c.json({ link: `${appUrl(c)}/reset-password?token=${token}` });
  });
