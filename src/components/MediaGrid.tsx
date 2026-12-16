import { useEffect, useState } from "react";
import { posterOf, sized } from "../lib/media";
import Lightbox from "./Lightbox";
import { t } from "../lib/i18n";
import PhotoAside from "./PhotoAside";

const isVideo = (url: string) => /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url); // signed links end in ?exp=…

type Status = { state: "done" } | { state: "waiting"; ahead: number } | { state: "converting"; percent: number };

/** The video's address with ?status=1, which says whether it is still being made ready for the web. */
const statusUrl = (url: string) => `${url}${url.includes("?") ? "&" : "?"}status=1`;

/**
 * A video on a post. Right after it is posted the site converts it for the
 * web (server/videos.ts); until then it plays as it was uploaded, and a bar
 * under it says how far along it is. Once ready it loads the new copy.
 */
function Video({ url }: { url: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [version, setVersion] = useState(0);
  const [posterTry, setPosterTry] = useState(0);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasBusy = false;
    let last: Status["state"] | null = null;
    async function check() {
      try {
        const res = await fetch(statusUrl(url), { credentials: "include" });
        if (!res.ok) return; // an older site: nothing to show
        const s = (await res.json()) as Status;
        if (stop) return;
        // The poster is made when converting starts: ask for it again then, and once done.
        if (last && last !== s.state) setPosterTry((n) => n + 1);
        last = s.state;
        setStatus(s);
        if (s.state === "done") {
          if (wasBusy) setVersion((v) => v + 1); // load the web copy
          return;
        }
        wasBusy = true;
        timer = setTimeout(check, s.state === "converting" ? 2000 : 5000);
      } catch {
        // offline for a moment: the video still plays
      }
    }
    void check();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [url]);

  const busy = status && status.state !== "done" ? status : null;
  const percent = busy?.state === "converting" ? busy.percent : 0;
  return (
    <div className="relative">
      <video key={version} src={url} poster={posterOf(url, posterTry)} controls playsInline preload="metadata" className="max-h-[32rem] w-full bg-black object-contain" />
      {busy && (
        <div className="space-y-1 bg-black/80 px-3 py-2 text-xs text-white" role="status">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <span className="h-2 w-2 animate-pulse rounded-full bg-primary-400" />
              {busy.state === "converting"
                ? t("Getting this video ready for the web… {0}%", [percent])
                : t("Waiting to get this video ready for the web…")}
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-white/20">
            <div
              className={`h-full rounded-full bg-primary-400 transition-[width] duration-700 ${busy.state === "waiting" ? "w-1/4 animate-pulse" : ""}`}
              style={busy.state === "converting" ? { width: `${Math.max(3, percent)}%` } : undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** A photo or video the phone app is still sending, in its place on the post. */
function OnItsWay() {
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-2 bg-ink-900 text-xs text-white/80" role="status">
      <span className="h-2 w-2 animate-pulse rounded-full bg-primary-400" />
      {t("A photo or video is on its way…")}
    </div>
  );
}

/** Tiles for files still being sent stop showing after a day: the phone must have given up. */
const stillComing = (pending: number, since?: string) =>
  pending > 0 && (!since || Date.now() - new Date(since).getTime() < 24 * 3600_000) ? pending : 0;

export default function MediaGrid({ urls, pending = 0, since, me }: {
  urls: string[];
  pending?: number;
  since?: string;
  /** Who is looking, on this site: an opened photo then shows its album caption and comments beside it. */
  me?: { id: string; is_admin: boolean } | null;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const waiting = stillComing(pending, since);
  if (urls.length === 0 && waiting === 0) return null;
  const cols = urls.length + waiting === 1 ? "grid-cols-1" : "grid-cols-2";
  // A tapped photo opens here, full screen, with the post's other photos and videos to swipe through.
  const items = urls.map((url) => (isVideo(url) ? { src: url, type: "video" as const } : { src: sized(url, 1920), type: "image" as const }));
  return (
    <div className={`grid ${cols} gap-1 overflow-hidden rounded-lg`}>
      {urls.map((url, i) =>
        isVideo(url) ? (
          <Video key={url} url={url} />
        ) : (
          <button key={url} type="button" onClick={() => setOpen(i)} className="block" aria-label={t("Open photo")}>
            <img src={sized(url, 960)} alt="" loading="lazy" className="max-h-[32rem] w-full object-cover" />
          </button>
        ),
      )}
      {Array.from({ length: waiting }, (_, i) => <OnItsWay key={`pending${i}`} />)}
      {open !== null && (
        <Lightbox
          items={items} index={open} onIndex={setOpen} onClose={() => setOpen(null)}
          aside={me && items[open]?.type === "image" ? <PhotoAside key={urls[open]} url={urls[open]} me={me} /> : undefined}
        />
      )}
    </div>
  );
}
