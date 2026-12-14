/**
 * Which links in a post's words are pictures, gifs or videos that can be
 * shown in place, instead of as a bare address. Many come from Facebook
 * imports: a Giphy or Tenor gif, a photo on another site, a YouTube video.
 *
 * Only https links are shown in place: an http picture on an https site is
 * blocked or flagged by browsers and the phone apps.
 */
export type MediaLink =
  | { kind: "image"; url: string; src: string }
  | { kind: "video"; url: string; src: string }
  | { kind: "embed"; url: string; src: string; provider: "youtube" | "vimeo"; tall?: boolean };

/** A web address in a post's words. */
export const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

const IMAGE_EXT = /\.(gif|jpe?g|png|webp|avif|bmp)$/i;
const VIDEO_EXT = /\.(mp4|webm|m4v|mov|ogv)$/i;
const YOUTUBE_ID = /^[\w-]{11}$/;

/** What a link shows as, or null for an ordinary link. */
export function mediaLink(url: string): MediaLink | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname;

  // YouTube: watch?v=, youtu.be/, shorts/, embed/, live/.
  let yt: string | null = null;
  let tall = false;
  if (host === "youtu.be") yt = path.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    if (path === "/watch") yt = u.searchParams.get("v");
    else {
      const m = path.match(/^\/(shorts|embed|live|v)\/([\w-]+)/);
      if (m) { yt = m[2]; tall = m[1] === "shorts"; }
    }
  }
  if (yt && YOUTUBE_ID.test(yt)) {
    const start = youtubeStart(u.searchParams.get("t") ?? u.searchParams.get("start"));
    return { kind: "embed", provider: "youtube", url, tall, src: `https://www.youtube-nocookie.com/embed/${yt}${start ? `?start=${start}` : ""}` };
  }

  // Vimeo: vimeo.com/123456 (and /123456/hash for unlisted videos).
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = path.match(/^\/(?:video\/)?(\d+)(?:\/([0-9a-f]+))?\/?$/);
    if (m) return { kind: "embed", provider: "vimeo", url, src: `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ""}` };
  }

  // Giphy pages: giphy.com/gifs/some-words-ID or /embed/ID show the gif itself.
  if (host === "giphy.com") {
    const m = path.match(/^\/(?:gifs|embed|stickers)\/(?:[\w-]*-)?([A-Za-z0-9]+)\/?$/);
    if (m) return { kind: "image", url, src: `https://media.giphy.com/media/${m[1]}/giphy.gif` };
  }

  // Imgur's .gifv is a page; the same name as .mp4 is the video.
  if (host === "i.imgur.com" && /\.gifv$/i.test(path)) {
    return { kind: "video", url, src: `https://i.imgur.com${path.replace(/\.gifv$/i, ".mp4")}` };
  }

  // Wiki pages about a file (Wikipedia, Commons) end in the file's name but are pages.
  if (/^\/wiki\//.test(path)) return null;

  if (IMAGE_EXT.test(path)) return { kind: "image", url, src: url };
  if (VIDEO_EXT.test(path)) return { kind: "video", url, src: url };
  return null;
}

/** YouTube's t= / start= as whole seconds: "90", "90s" or "1m30s". */
function youtubeStart(t: string | null): number {
  if (!t) return 0;
  if (/^\d+s?$/.test(t)) return parseInt(t, 10);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m) return 0;
  return (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0);
}

/** The most links one post or comment shows in place; any more stay links. */
export const MAX_MEDIA_LINKS = 4;

/** The media links in some words, each once, at most MAX_MEDIA_LINKS. */
export function linkedMedia(text: string): MediaLink[] {
  const out: MediaLink[] = [];
  for (const [url] of text.matchAll(URL_RE)) {
    if (out.length >= MAX_MEDIA_LINKS) break;
    const m = mediaLink(url);
    if (m && !out.some((o) => o.src === m.src)) out.push(m);
  }
  return out;
}
