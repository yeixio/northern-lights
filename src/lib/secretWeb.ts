import { useCallback, useEffect, useState } from "react";
import { browserStorageKey, httpFiles, IndexedDbBackend, SealedStore, SecretChats, type SecretChat } from "./e2e";
import { api } from "./api";
import { useLive } from "./live";

// Secret chats on the website (docs/secret-chats.md): one engine per signed-in person in this browser.
let current: { userId: string; engine: Promise<SecretChats> } | null = null;

function browserName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""}`;
}

export function webSecretChats(userId: string): Promise<SecretChats> {
  if (current?.userId !== userId) {
    const engine = browserStorageKey().then((key) => {
      const store = new SealedStore(new IndexedDbBackend(), key, `${location.origin}|${userId}|`);
      const call = <T,>(method: string, path: string, body?: unknown) =>
        method === "GET" ? api.get<T>(path) : method === "PUT" ? api.put<T>(path, body) : method === "DELETE" ? api.del<T>(path) : api.post<T>(path, body);
      return new SecretChats(call, store, location.origin, userId, browserName(), httpFiles(""));
    });
    current = { userId, engine };
    engine.catch(() => {
      if (current?.engine === engine) current = null;
    });
  }
  return current.engine;
}

/** Signing out ends this browser's secret chats (the site removes its half with the sign-in). */
export async function forgetWebSecretChats(userId?: string) {
  if (userId && typeof indexedDB !== "undefined") webSecretChats(userId);
  const engine = await current?.engine.catch(() => null);
  await engine?.forgetHere().catch(() => undefined);
  current = null;
}

/**
 * This browser's secret chats, kept up to date. The browser is set up for
 * them the first time, which only makes keys and gives the site the public
 * halves. `enabled` is false on sites without secret chats.
 */
export function useWebSecretChats(userId: string | undefined, enabled: boolean) {
  const [engine, setEngine] = useState<SecretChats | null>(null);
  const [chats, setChats] = useState<SecretChat[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (sync = true) => {
    if (!userId || !enabled || typeof indexedDB === "undefined") return;
    try {
      const e = await webSecretChats(userId);
      setEngine(e);
      if (!(await e.ready())) await e.setUp();
      if (sync) await e.sync();
      setChats(await e.chats());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [userId, enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useLive("messages", () => void refresh());

  return { engine, chats, error, refresh };
}
