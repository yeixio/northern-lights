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
