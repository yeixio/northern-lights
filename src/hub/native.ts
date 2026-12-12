import { Capacitor, registerPlugin } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";

/** True inside the iPhone and Android apps, false in a browser (`npm run dev:hub`). */
export const isNative = Capacitor.isNativePlatform();

/**
 * The phone's own secure storage: the iOS Keychain, or on Android values
 * encrypted with a key that never leaves the Android Keystore. The plugin is
 * part of the app itself (mobile/ios/App/App/SecureStore.swift and
 * mobile/android/.../SecureStorePlugin.java).
 */
interface SecureStorePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}
const SecureStore = registerPlugin<SecureStorePlugin>("SecureStore");

/**
 * Keys kept in secure storage instead of the WebView's localStorage. The site
 * list holds every site's sign-in token, so it never goes to plain app storage.
 */
const SECURE = ["nl-hub-sites"];

/** What secure storage held when the app started, so reads can stay synchronous. */
const loaded = new Map<string, string>();
let secureWorks = true;

/** Before the app starts: load the secure values, and move any left over from older versions. */
export async function restoreStorage() {
  if (!isNative) return;
  for (const key of SECURE) {
    let value: string | null = null;
    try {
      value = (await SecureStore.get({ key })).value;
    } catch {
      secureWorks = false;
    }
    // Earlier versions of the app kept the list in localStorage and Preferences.
    const old = localStorage.getItem(key) ?? (await Preferences.get({ key }).catch(() => ({ value: null }))).value;
    if (value === null && old !== null) {
      value = old;
      if (secureWorks) await SecureStore.set({ key, value }).catch(() => { secureWorks = false; });
    }
    if (secureWorks) {
      localStorage.removeItem(key);
      await Preferences.remove({ key }).catch(() => undefined);
    }
    if (value !== null) loaded.set(key, value);
  }
}

/** Reads a value that may be kept in secure storage. */
export function readKept(key: string): string | null {
  if (isNative && SECURE.includes(key)) return loaded.get(key) ?? null;
  return localStorage.getItem(key);
}

/** Saves a value, in secure storage when it belongs there. */
export function keep(key: string, value: string) {
  if (isNative && SECURE.includes(key)) {
    loaded.set(key, value);
    if (secureWorks) {
      void SecureStore.set({ key, value }).catch(() => undefined);
      return;
    }
    // Only if the phone's secure storage fails: plain app storage, as before.
    void Preferences.set({ key, value }).catch(() => undefined);
  }
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows can refuse storage; the value still works until the tab closes.
  }
}

const SECRET_CHAT_KEY = "nl-secret-chats-key";

/**
 * The key that seals this device's secret chats (src/lib/e2e/store.ts). In
 * the apps it is kept in the Keychain or Keystore, and only there: if the
 * phone's secure storage doesn't work, secret chats are refused rather than
 * kept somewhere weaker. In a browser it is a non-extractable WebCrypto key.
 */
export async function secretChatStorageKey(): Promise<CryptoKey> {
  const { browserStorageKey, importStorageKey, newRawStorageKey } = await import("../lib/e2e/store");
  const { b64, unb64 } = await import("../lib/e2e/bytes");
  if (!isNative) return browserStorageKey();
  const broken = new Error("This phone's secure storage isn't working, so secret chats can't be used on it");
  let value: string | null;
  try {
    value = (await SecureStore.get({ key: SECRET_CHAT_KEY })).value;
  } catch {
    throw broken;
  }
  if (value === null) {
    value = b64(newRawStorageKey());
    try {
      await SecureStore.set({ key: SECRET_CHAT_KEY, value });
    } catch {
      throw broken;
    }
  }
  return importStorageKey(unb64(value));
}

/** Forgets the secret chat key, so this device's secret chats can never be opened again. */
export async function forgetSecretChatStorageKey() {
  if (!isNative) {
    const { forgetBrowserStorageKey } = await import("../lib/e2e/store");
    return forgetBrowserStorageKey();
  }
  await SecureStore.remove({ key: SECRET_CHAT_KEY }).catch(() => undefined);
}

/**
 * Guards the screen while a secret chat is open: Android keeps it out of
 * screenshots and recordings, and iOS (which can't) reports screenshots so
 * the other person can be told. Answers with a function that stops it.
 */
interface ScreenGuardPlugin {
  protect(): Promise<void>;
  unprotect(): Promise<void>;
  addListener(event: "screenshot", fn: () => void): Promise<{ remove: () => Promise<void> }>;
}
const ScreenGuard = registerPlugin<ScreenGuardPlugin>("ScreenGuard");

export function guardScreen(onScreenshot: () => void): () => void {
  if (!isNative) return () => undefined;
  let stopped = false;
  const listener = ScreenGuard.addListener("screenshot", onScreenshot).catch(() => null);
  void ScreenGuard.protect().catch(() => undefined);
  return () => {
    if (stopped) return;
    stopped = true;
    void listener.then((l) => l?.remove());
    void ScreenGuard.unprotect().catch(() => undefined);
  };
}
