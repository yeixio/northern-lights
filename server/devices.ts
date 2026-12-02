import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { hashToken, newToken } from "./auth.js";
import { config } from "./config.js";
import type { DB } from "./db/index.js";
import type { User } from "./db/schema.js";
import { sendMail, siteMailSettings } from "./mail.js";
import { siteUrl } from "./url.js";

// New sign-in alerts: a member gets an email when their account is signed in
// to from a browser it hasn't been used on before, or from the app.

const DEVICE_COOKIE = "nl_device";
const MAX_KNOWN = 30;

const known = (u: Pick<User, "known_devices">) => (u.known_devices ? (JSON.parse(u.known_devices) as string[]) : null);

/** "Firefox on Windows" from a User-Agent, roughly; good enough to recognise your own sign-in. */
export function browserName(agent: string | undefined) {
  if (!agent) return "a browser";
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox"
    : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "a browser";
  const system = /iPhone|iPad/.test(agent) ? "iPhone or iPad" : /Android/.test(agent) ? "Android" : /Windows/.test(agent) ? "Windows"
    : /Mac OS X/.test(agent) ? "Mac" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

/** Marks this browser as one the member uses. Returns true when it was not known before. */
export async function rememberBrowser(c: Context, db: DB, userId: string) {
  const user = await db.selectFrom("users").select("known_devices").where("id", "=", userId).executeTakeFirst();
  if (!user) return false;
  let token = getCookie(c, DEVICE_COOKIE);
  const list = known(user) ?? [];
  if (token && list.includes(hashToken(token))) return false;
  token ??= newToken().token;
  setCookie(c, DEVICE_COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: config.cookieSecure, path: "/", maxAge: 400 * 86_400 }); // as long as browsers keep a cookie
  await db.updateTable("users").set({ known_devices: JSON.stringify([...list, hashToken(token)].slice(-MAX_KNOWN)) })
    .where("id", "=", userId).execute();
  return true;
}

/** Tells a member by email that their account was just signed in to. Never throws. */
export async function alertSignIn(db: DB, user: Pick<User, "email">, url: string, from: string) {
  try {
    const { siteName } = await siteMailSettings(db);
    await sendMail(db, user.email, `New sign-in to ${siteName}`,
      `Your account on ${siteName} was just signed in to from ${from}.\n\n`
      + "If that was you, there is nothing to do.\n\n"
      + `If it wasn't, change your password now: ${url}/app/account\n`
      + `Then look at "Get the app" for phones that are signed in, and turn on two-step sign-in on the Account page.\n`);
  } catch (err) {
    console.error("[devices] alert failed:", err);
  }
}

/** After a password sign-in on the website: remember the browser, and say so by email when it is new. */
export async function noteSignIn(c: Context, db: DB, user: User) {
  // Accounts from before this existed have no list yet; their first sign-in fills it quietly.
  const first = known(user) === null;
  const fresh = await rememberBrowser(c, db, user.id);
  if (fresh && !first) void alertSignIn(db, user, siteUrl(c), browserName(c.req.header("user-agent")));
}
