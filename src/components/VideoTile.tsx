import { useState } from "react";
import { Play } from "lucide-react";
import { posterOf } from "../lib/media";
import { t } from "../lib/i18n";

/** The round play mark that says a tile or preview is a video. Its parent must be `relative`. */
export function PlayBadge({ small = false }: { small?: boolean }) {
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-label={t("Video")} role="img">
      <span className={`flex items-center justify-center rounded-full bg-black/55 text-white shadow ring-1 ring-white/30 ${small ? "h-7 w-7" : "h-10 w-10"}`}>
        <Play size={small ? 14 : 20} fill="currentColor" className="translate-x-px" />
      </span>
    </span>
  );
}

/**
 * A video on an album or memories tile: its poster with a play mark. Sites
 * from before posters (or a poster not made yet) show the video's own first
 * frame instead.
 */
export default function VideoTile({ url, className }: { url: string; className: string }) {
  const [noPoster, setNoPoster] = useState(false);
  return (
    <span className="relative block h-full w-full">
      {noPoster
        ? <video src={`${url}#t=0.1`} preload="metadata" muted playsInline className={className} />
        : <img src={posterOf(url)} alt="" loading="lazy" className={className} onError={() => setNoPoster(true)} />}
      <PlayBadge />
    </span>
  );
}
