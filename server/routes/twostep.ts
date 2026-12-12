import { vaultOf } from "../atrest.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { rateLimit, requireUser, verifyPassword, type AppEnv } from "../auth.js";
import { now, type DB } from "../db/index.js";
import type { User } from "../db/schema.js";
import { siteMailSettings } from "../mail.js";
import { matchCode, newRecoveryCodes, newSecret, otpauthUri, recoveryHash } from "../twostep.js";

// Two-step sign-in for a member's own account. Turned on and off on the
// website; signing in with it works on the website and in the app.

const codes = (u: Pick<User, "recovery_codes">) => (u.recovery_codes ? (JSON.parse(u.recovery_codes) as string[]) : []);

/** The newest 30-second step each member used, so a code seen over a shoulder can't be used again. */
const lastStep = new Map<string, number>();

/**
 * Checks the second step of a sign-in. Returns null when the member may go
 * on, or what to tell them. A recovery code works once.
 */
export async function passTwoStep(db: DB, user: User, code: string | undefined) {
  if (!user.totp_enabled || !user.totp_secret) return null;
  if (!code) return { error: "Enter the 6-digit code from your authenticator app", two_step: true };
  const step = matchCode(user.totp_secret, code);
  if (step !== null && step > (lastStep.get(user.id) ?? 0)) {
    lastStep.set(user.id, step);
    return null;
  }
  const left = codes(user);
  const hash = recoveryHash(code);
  if (left.includes(hash)) {
    await db.updateTable("users").set({ recovery_codes: JSON.stringify(left.filter((h) => h !== hash)) }).where("id", "=", user.id).execute();
    return null;
  }
  return { error: "That code isn't right. Use the newest code from your app, or a recovery code.", two_step: true };
}

export const clearTwoStep = (db: DB, userId: string) =>
  db.updateTable("users").set({ totp_enabled: 0, totp_secret: null, recovery_codes: null, updated_at: now() }).where("id", "=", userId).execute();

async function withPassword(user: User, password: string) {
  rateLimit(`two-step:${user.id}`);
  if (!(await verifyPassword(password, user.password_hash))) throw new HTTPException(400, { message: "That password is wrong" });
}

const password = z.object({ password: z.string() });

export const twoStepRoutes = new Hono<AppEnv>()
  .use("/me/two-step/*", async (c, next) => {
    requireUser(c);
    if (c.get("viaDevice")) throw new HTTPException(403, { message: "Set up two-step sign-in on the website" });
    await next();
  })

  .get("/me/two-step", (c) => {
    const user = requireUser(c);
    return c.json({ enabled: Boolean(user.totp_enabled), recovery_codes_left: user.totp_enabled ? codes(user).length : 0 });
  })

  // Step one of turning it on: a new secret to scan. Nothing changes for sign-in until a code confirms it.
  .post("/me/two-step/start", async (c) => {
    const user = requireUser(c);
    await withPassword(user, password.parse(await c.req.json()).password);
    if (user.totp_enabled) throw new HTTPException(400, { message: "Two-step sign-in is already on" });
    const db = c.get("db");
    const secret = newSecret();
    await db.updateTable("users").set({ totp_secret: vaultOf(db).sealText(secret) }).where("id", "=", user.id).execute();
    const { siteName } = await siteMailSettings(db);
    return c.json({ secret, uri: otpauthUri(secret, user.email, siteName) });
  })

  .post("/me/two-step/confirm", async (c) => {
    const user = requireUser(c);
    const { code } = z.object({ code: z.string().trim().max(20) }).parse(await c.req.json());
    rateLimit(`two-step:${user.id}`);
    if (user.totp_enabled || !user.totp_secret) throw new HTTPException(400, { message: "Start again from the Account page" });
    const step = matchCode(user.totp_secret, code);
    if (step === null) {
      throw new HTTPException(400, { message: "That code isn't right. Check the time on your phone and use the newest code." });
    }
    lastStep.set(user.id, step);
    const fresh = newRecoveryCodes();
    await c.get("db").updateTable("users")
      .set({ totp_enabled: 1, recovery_codes: JSON.stringify(fresh.hashes), updated_at: now() }).where("id", "=", user.id).execute();
    return c.json({ recovery_codes: fresh.codes });
  })

  .post("/me/two-step/off", async (c) => {
    const user = requireUser(c);
    await withPassword(user, password.parse(await c.req.json()).password);
    await clearTwoStep(c.get("db"), user.id);
    return c.json({ ok: true });
  });
