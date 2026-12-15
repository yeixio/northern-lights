import { Capacitor, registerPlugin } from "@capacitor/core";
import type { Site } from "./sites";
import type { UploadProgress } from "../lib/upload";
import { t } from "../lib/i18n";

/**
 * Uploads that go on with the app closed. The phone sends them itself
 * (mobile/ios/App/App/BackgroundUpload.swift), and the site files each
 * one into its post or album when it arrives (POST /api/uploads?post= or
 * ?album=), so nothing needs the app afterwards.
 *
 * iPhone only for now. The Android version (a WorkManager job running as a
 * dataSync foreground service, still in git history) needs
 * Google Play's foreground service declaration first. Without the plugin,
 * Android uses the in-app upload.
 */
interface BackgroundUploadPlugin {
  begin(options: { name: string; type: string }): Promise<{ id: string }>;
  append(options: { id: string; data: string }): Promise<void>;
  start(options: { id: string; url: string; token: string; title: string }): Promise<void>;
  cancel(options: { id: string }): Promise<void>;
}
const BackgroundUpload = registerPlugin<BackgroundUploadPlugin>("BackgroundUpload");

/** Whether this app and this site can send in the background. */
export const sendsInBackground = (site: Site) =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("BackgroundUpload") && site.info.features.includes("background-uploads");

/** Pieces the file is copied over in: big enough to be quick, small enough for the bridge. */
const PIECE = 3 * 1024 * 1024;

function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Hands the files to the phone to send to `target` (a post or an album).
 * Resolves once they are copied over, which only takes a moment; from then on
 * the app may be closed. onProgress reports the copying.
 */
export async function sendInBackground(
  site: Site, files: File[], target: { post: string } | { album: string }, onProgress?: (p: UploadProgress | null) => void,
) {
  const query = "post" in target ? `post=${encodeURIComponent(target.post)}` : `album=${encodeURIComponent(target.album)}`;
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let done = 0;
  try {
    for (const [i, f] of files.entries()) {
      const { id } = await BackgroundUpload.begin({ name: f.name || "file", type: f.type || "application/octet-stream" });
      try {
        for (let at = 0; at < f.size; at += PIECE) {
          const piece = new Uint8Array(await f.slice(at, at + PIECE).arrayBuffer());
          await BackgroundUpload.append({ id, data: base64(piece) });
          done += piece.length;
          onProgress?.({ file: i + 1, files: files.length, percent: Math.round((done / total) * 100) });
        }
      } catch (err) {
        await BackgroundUpload.cancel({ id }).catch(() => undefined);
        throw err;
      }
      await BackgroundUpload.start({
        id, url: `${site.url}/api/uploads?${query}`, token: site.token,
        title: t("Sending {0} to {1}", [f.name || t("a photo"), site.info.name]),
      });
    }
  } finally {
    onProgress?.(null);
  }
}
