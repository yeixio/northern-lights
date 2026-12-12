import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  endSession, hashPassword, hashToken, newToken, rateLimit, requireUser, resetExpiry, startSession,
  sameSecret, verifyPassword, type AppEnv,
} from "../auth.js";
import { newId, now, type DB } from "../db/index.js";
import { mailEnabled, sendMail } from "../mail.js";
import { parseJson } from "../appearance.js";
import { notify } from "../notify.js";
import { siteUrl } from "../url.js";
import { profile } from "../serialize.js";
import { appUrl } from "../url.js";
import { config } from "../config.js";
import { storageUsage } from "./files.js";
import { RestoreError, restoreBackup } from "../backup.js";
import { passTwoStep } from "./twostep.js";
import { noteSignIn, rememberBrowser } from "../devices.js";
import type { Storage } from "../storage.js";

const password = z.string().min(8, "Use at least 8 characters").max(200);
const name = z.string().trim().min(1).max(100);
const email = z.string().trim().toLowerCase().pipe(z.email());

/** `code` is the second step, for members who turned that on: from their authenticator app, or a recovery code. */
export const loginSchema = z.object({ email, password: z.string(), code: z.string().trim().max(20).optional() });
/** `email` is only for a shared invite link; an invitation already knows who it is for. */
export const acceptSchema = z.object({ token: z.string(), password, first_name: name, last_name: name, email: email.optional() });

/**
 * Who can join from the public page, chosen in Site settings:
 *  - invite:  only people with an invitation or a shared link (the default)
 *  - request: anyone can ask; an admin approves or declines each request
 *  - open:    anyone can make an account and is in right away
 */
export const SIGNUP_MODES = ["invite", "request", "open"] as const;
export type SignupMode = (typeof SIGNUP_MODES)[number];

export const joinSchema = z.object({
  email, password, first_name: name, last_name: name,
  /** A few words to the admins: who they are, how they know the site. */
  note: z.string().trim().max(500).optional(),
  // Hidden from people; a program that fills in every field gives itself away.
  website: z.string().max(200).optional(),
});

// Spam limits for joining from the public page. Per address, and for the whole
// site, so a flood from many addresses still stops at a number an admin can clean up.
const JOINS_PER_ADDRESS_PER_HOUR = 3;
const JOINS_PER_DAY = 30;
const MAX_WAITING = 100;
// Admins get at most one email about new requests in this time; the notification list has all of them.
const REQUEST_EMAIL_GAP_MS = 30 * 60_000;
let requestEmailedAt = 0;

export async function signupMode(db: DB): Promise<SignupMode> {
  const s = await db.selectFrom("site_settings").select("signup_mode").executeTakeFirst();
  return SIGNUP_MODES.includes(s?.signup_mode as SignupMode) ? s!.signup_mode as SignupMode : "invite";
}

/**
 * Joining from the public page, without an invitation. Asking to join makes a
 * waiting account (like a shared link that needs approval); an open site lets
 * the person straight in. `id` is null when the form was filled in by a bot:
 * it is answered like a request so the bot learns nothing.
 */
export async function joinFromSite(db: DB, body: z.infer<typeof joinSchema>, opts: { siteUrl: string; address: string }):
  Promise<{ id: string | null; pending: boolean }> {
  const mode = await signupMode(db);
  if (mode === "invite") throw new HTTPException(403, { message: "This site is invite-only. Ask a member to invite you." });
  rateLimit(`signup:${opts.address}`, JOINS_PER_ADDRESS_PER_HOUR, 3_600_000);
  if (body.website) return { id: null, pending: true };
  if (mode === "request") {
    const waiting = await db.selectFrom("users").select((eb) => eb.fn.countAll<number>().as("n")).where("pending", "=", 1).executeTakeFirstOrThrow();
    if (Number(waiting.n) >= MAX_WAITING) {
      throw new HTTPException(429, { message: "Lots of people are waiting to join already. Try again in a few days." });
    }
  }
  try {
    rateLimit("signup:site", JOINS_PER_DAY, 86_400_000);
  } catch {
    throw new HTTPException(429, { message: "Joining is paused for today. Try again tomorrow." });
  }
  const pending = mode === "request";
  const id = newId();
  const t = now();
  await db.transaction().execute(async (trx) => {
    const taken = await trx.selectFrom("users").select("id").where("email", "=", body.email).executeTakeFirst();
    if (taken) throw new HTTPException(409, { message: "An account with this email already exists. Try signing in." });
    await trx.insertInto("users").values({
      id, email: body.email, password_hash: await hashPassword(body.password),
      first_name: body.first_name, last_name: body.last_name, join_note: body.note || null,
      is_admin: 0, is_active: pending ? 0 : 1, pending: pending ? 1 : 0, created_at: t, updated_at: t,
    }).execute();
    // An invitation to the same address is used up too.
    await trx.updateTable("invitations").set({ accepted_at: t }).where("email", "=", body.email).where("accepted_at", "is", null).execute();
  });
  const admins = await db.selectFrom("users").select(["id", "email"]).where("is_admin", "=", 1).where("is_active", "=", 1).execute();
  for (const a of admins) {
    await notify(db, opts.siteUrl, { userId: a.id, actorId: id, kind: pending ? "join_request" : "signed_up", text: body.note ?? "" });
  }
  // A request waits on an admin, so they hear about it by email too, whatever their notification choice.
  if (pending && Date.now() - requestEmailedAt > REQUEST_EMAIL_GAP_MS && (await mailEnabled(db))) {
    requestEmailedAt = Date.now();
    const site = await db.selectFrom("site_settings").select("site_name").executeTakeFirst();
    const who = `${body.first_name} ${body.last_name}`.trim();
    for (const a of admins) {
      void sendMail(db, a.email, `${who} asked to join ${site?.site_name ?? "Northern Lights"}`,
        `${who} <${body.email}> asked to join from the public page.${body.note ? `\n\n"${body.note}"` : ""}\n\n`
        + `Approve or decline here: ${opts.siteUrl}/app/admin\n`);
    }
  }
  return { id, pending };
}

/** Checks an email and password, shared by the website's and the app's sign-in. */
export async function checkLogin(db: DB, body: z.infer<typeof loginSchema>) {
  rateLimit(`login:${body.email}`);
  const user = await db.selectFrom("users").selectAll().where("email", "=", body.email).executeTakeFirst();
  const ok = user && (await verifyPassword(body.password, user.password_hash));
  if (!user || !ok) throw new HTTPException(401, { message: "Wrong email or password" });
  if (!user.is_active && user.pending) throw new HTTPException(403, { message: "Your request to join is waiting for an admin to approve it" });
  if (!user.is_active) throw new HTTPException(403, { message: "This account has been suspended" });
  return user;
}

/** A shared invite link that can still be used, by its token. */
export const openInviteLink = (db: DB, token: string) =>
  db.selectFrom("invite_links").selectAll()
    .where("token_hash", "=", hashToken(token))
    .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", now())]))
    .where((eb) => eb.or([eb("max_uses", "is", null), eb("uses", "<", eb.ref("max_uses"))]))
    .executeTakeFirst();

/** Creates an account from a shared link. With approval asked, it waits (signed out) for an admin. */
async function joinWithLink(db: DB, body: z.infer<typeof acceptSchema>, siteUrl: string) {
  const link = await openInviteLink(db, body.token);
  if (!link) throw new HTTPException(400, { message: "This invite has expired or was already used" });
  rateLimit(`join:${link.id}`, 60);
  if (!body.email) throw new HTTPException(400, { message: "Enter your email address to join" });
  const id = newId();
  const t = now();
  const pending = Boolean(link.needs_approval);
  await db.transaction().execute(async (trx) => {
    const taken = await trx.selectFrom("users").select("id").where("email", "=", body.email!).executeTakeFirst();
    if (taken) throw new HTTPException(409, { message: "An account with this email already exists. Try signing in." });
    // Counted here, with the limit checked again, so two people can't take the last place.
    const counted = await trx.updateTable("invite_links").set((eb) => ({ uses: eb("uses", "+", 1) })).where("id", "=", link.id)
      .where((eb) => eb.or([eb("max_uses", "is", null), eb("uses", "<", eb.ref("max_uses"))])).executeTakeFirst();
    if (!Number(counted.numUpdatedRows)) throw new HTTPException(400, { message: "This invite link is full. Ask for a new one." });
    await trx.insertInto("users").values({
      id, email: body.email!, password_hash: await hashPassword(body.password),
      first_name: body.first_name, last_name: body.last_name,
      is_admin: 0, is_active: pending ? 0 : 1, pending: pending ? 1 : 0, created_at: t, updated_at: t,
    }).execute();
    // An invitation to the same address is used up too.
    await trx.updateTable("invitations").set({ accepted_at: t }).where("email", "=", body.email!).where("accepted_at", "is", null).execute();
  });
  if (pending) {
    const admins = await db.selectFrom("users").select("id").where("is_admin", "=", 1).where("is_active", "=", 1).execute();
    for (const a of admins) await notify(db, siteUrl, { userId: a.id, actorId: id, kind: "join_request", text: link.label });
  } else if (link.created_by) {
    await notify(db, siteUrl, { userId: link.created_by, actorId: id, kind: "joined", text: link.label });
  }
  return { id, pending };
}

/**
 * Creates the account an invite is for. `pending` means it came from a shared
 * link that asks for approval: the account exists but can't sign in yet.
 */
export async function acceptInvite(db: DB, body: z.infer<typeof acceptSchema>, siteUrl: string): Promise<{ id: string; pending: boolean }> {
  const id = newId();
  const t = now();
  let invitedBy: string | null = null;
  const personal = await db.selectFrom("invitations").select("id").where("token_hash", "=", hashToken(body.token)).executeTakeFirst();
  if (!personal) return joinWithLink(db, body, siteUrl);
  await db.transaction().execute(async (trx) => {
    const invite = await trx.selectFrom("invitations").selectAll()
      .where("token_hash", "=", hashToken(body.token))
      .where("accepted_at", "is", null)
      .where("expires_at", ">", t)
      .executeTakeFirst();
    if (!invite) throw new HTTPException(400, { message: "This invite has expired or was already used" });
    invitedBy = invite.invited_by;
    const taken = await trx.selectFrom("users").select("id").where("email", "=", invite.email).executeTakeFirst();
    if (taken) throw new HTTPException(409, { message: "An account with this email already exists. Try signing in." });
    await trx.insertInto("users").values({
      id, email: invite.email, password_hash: await hashPassword(body.password),
      first_name: body.first_name, last_name: body.last_name,
      is_admin: 0, is_active: 1, created_at: t, updated_at: t,
    }).execute();
    await trx.updateTable("invitations").set({ accepted_at: t }).where("email", "=", invite.email)
      .where("accepted_at", "is", null).execute();
  });
  if (invitedBy) await notify(db, siteUrl, { userId: invitedBy, actorId: id, kind: "joined" });
  return { id, pending: false };
}

export const authRoutes = (storage: Storage) => new Hono<AppEnv>()
  .get("/session", async (c) => {
    const db = c.get("db");
    const user = c.get("user");
    const anyUser = await db.selectFrom("users").select("id").limit(1).executeTakeFirst();
    const me = user ? { ...profile(user), preferences: parseJson(user.preferences), two_step: Boolean(user.totp_enabled) } : null;
    return c.json({
      user: me,
      needsSetup: !anyUser,
      // A hosted site is claimed with its setup link, not by whoever finds it first.
      setupNeedsLink: !anyUser && Boolean(config.setupToken),
      readOnly: config.readOnly,
      // Admins are told when a site with a storage limit is getting full.
      storage: user?.is_admin && config.storageQuotaBytes > 0 ? await storageUsage(db) : undefined,
      mailEnabled: await mailEnabled(db),
    });
  })

  // First-run: create the admin account. Only works while there are no users,
  // and on a hosted site only with its setup token.
  .post("/setup", async (c) => {
    const db = c.get("db");
    const body = z.object({ email, password, first_name: name, last_name: name, setup_token: z.string().optional() })
      .parse(await c.req.json());
    if (config.setupToken && !sameSecret(body.setup_token ?? "", config.setupToken)) {
      rateLimit(`setup:${c.req.header("x-forwarded-for") ?? "local"}`);
      throw new HTTPException(403, { message: "This site is set up with the link from its welcome email" });
    }
    const id = newId();
    const t = now();
    const created = await db.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom("users").select("id").limit(1).executeTakeFirst();
      if (existing) return false;
      await trx.insertInto("users").values({
        id, email: body.email, password_hash: await hashPassword(body.password),
        first_name: body.first_name, last_name: body.last_name,
        is_admin: 1, is_active: 1, created_at: t, updated_at: t,
      }).execute();
      return true;
    });
    if (!created) throw new HTTPException(409, { message: "Setup is already complete" });
    await startSession(c, db, id);
    await rememberBrowser(c, db, id);
    return c.json({ ok: true });
  })

  // Moving a site: a brand new site can be filled from a backup file instead of
  // being set up. The body is the .tar.gz itself. Same rules as /setup.
  .post("/restore", async (c) => {
    const db = c.get("db");
    if (config.setupToken && !sameSecret(c.req.query("setup_token") ?? "", config.setupToken)) {
      rateLimit(`setup:${c.req.header("x-forwarded-for") ?? "local"}`);
      throw new HTTPException(403, { message: "This site is set up with the link from its welcome email" });
    }
    if (await db.selectFrom("users").select("id").limit(1).executeTakeFirst()) {
      throw new HTTPException(409, { message: "Setup is already complete" });
    }
    if (!c.req.raw.body) throw new HTTPException(400, { message: "Choose a backup file" });
    try {
      const done = await restoreBackup(db, storage, c.req.raw.body as unknown as AsyncIterable<Uint8Array>);
      return c.json({ ok: true, members: done.tables.users ?? 0, posts: done.tables.posts ?? 0, files: done.files });
    } catch (err) {
      if (err instanceof RestoreError) throw new HTTPException(400, { message: err.message });
      throw err;
    }
  })

  .post("/login", async (c) => {
    const db = c.get("db");
    const body = loginSchema.parse(await c.req.json());
    const user = await checkLogin(db, body);
    const stopped = await passTwoStep(db, user, body.code);
    if (stopped) return c.json(stopped, 403);
    await startSession(c, db, user.id);
    await noteSignIn(c, db, user);
    return c.json({ user: profile(user) });
  })

  .post("/logout", async (c) => {
    await endSession(c, c.get("db"));
    return c.json({ ok: true });
  })

  .post("/password", async (c) => {
    const db = c.get("db");
    const user = requireUser(c);
    const body = z.object({ current: z.string(), password }).parse(await c.req.json());
    if (!(await verifyPassword(body.current, user.password_hash))) {
      throw new HTTPException(400, { message: "Current password is wrong" });
    }
    await db.updateTable("users").set({ password_hash: await hashPassword(body.password), updated_at: now() })
      .where("id", "=", user.id).execute();
    return c.json({ ok: true });
  })

  // Emails a reset link when SMTP is set up. Always answers the same way so it
  // can't be used to discover who is a member.
  .post("/password/forgot", async (c) => {
    const db = c.get("db");
    const body = z.object({ email }).parse(await c.req.json());
    rateLimit(`forgot:${body.email}`, 5);
    const user = await db.selectFrom("users").select(["id", "is_active"]).where("email", "=", body.email).executeTakeFirst();
    const mailOn = await mailEnabled(db);
    if (user?.is_active && mailOn) {
      const { token, hash } = newToken();
      await db.insertInto("password_resets")
        .values({ token_hash: hash, user_id: user.id, expires_at: resetExpiry(), created_at: now() }).execute();
      await sendMail(db, body.email, "Reset your password",
        `Someone asked to reset your password. If it was you, open this link within 2 hours:\n\n${appUrl(c)}/reset-password?token=${token}\n`);
    }
    return c.json({ ok: true, mailEnabled: mailOn });
  })

  .post("/password/reset", async (c) => {
    const db = c.get("db");
    const body = z.object({ token: z.string(), password }).parse(await c.req.json());
    const reset = await db.selectFrom("password_resets").selectAll()
      .where("token_hash", "=", hashToken(body.token))
      .where("used_at", "is", null)
      .where("expires_at", ">", now())
      .executeTakeFirst();
    if (!reset) throw new HTTPException(400, { message: "This reset link has expired or was already used" });
    await db.transaction().execute(async (trx) => {
      await trx.updateTable("password_resets").set({ used_at: now() }).where("token_hash", "=", reset.token_hash).execute();
      await trx.updateTable("users").set({ password_hash: await hashPassword(body.password), updated_at: now() })
        .where("id", "=", reset.user_id).execute();
      await trx.deleteFrom("sessions").where("user_id", "=", reset.user_id).execute();
    });
    await startSession(c, db, reset.user_id);
    return c.json({ ok: true });
  })

  // Invite landing page: look up who the invite is for.
  .get("/invitations/:token", async (c) => {
    const invite = await c.get("db").selectFrom("invitations").select(["email", "message"])
      .where("token_hash", "=", hashToken(c.req.param("token")))
      .where("accepted_at", "is", null)
      .where("expires_at", ">", now())
      .executeTakeFirst();
    if (invite) return c.json(invite);
    // Or a shared link: anyone with it can join, so it has no email of its own.
    const link = await openInviteLink(c.get("db"), c.req.param("token"));
    if (!link) throw new HTTPException(404, { message: "This invite has expired or was already used" });
    return c.json({ email: null, message: link.message, shared: true, needs_approval: Boolean(link.needs_approval) });
  })

  // Joining from the public page, when Site settings allow it.
  .post("/join", async (c) => {
    const db = c.get("db");
    const body = joinSchema.parse(await c.req.json());
    const { id, pending } = await joinFromSite(db, body, { siteUrl: siteUrl(c), address: c.req.header("x-forwarded-for") ?? "local" });
    if (pending || !id) return c.json({ ok: true, pending: true }, 202);
    await startSession(c, db, id);
    await rememberBrowser(c, db, id);
    return c.json({ ok: true });
  })

  .post("/invitations/accept", async (c) => {
    const db = c.get("db");
    const { id, pending } = await acceptInvite(db, acceptSchema.parse(await c.req.json()), siteUrl(c));
    if (pending) return c.json({ ok: true, pending: true }, 202);
    await startSession(c, db, id);
    await rememberBrowser(c, db, id);
    return c.json({ ok: true });
  });

