import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { History, X } from "lucide-react";
import { api } from "../lib/api";
import { sized } from "../lib/media";
import type { Media, Post } from "../lib/types";
import { t, tn } from "../lib/i18n";
import VideoTile, { PlayBadge } from "./VideoTile";
import { URL_RE, linkedMedia, mediaThumb } from "../lib/mediaLinks";

interface Day {
  date: string;
  posts: Post[];
  photos: (Pick<Media, "id" | "url" | "type" | "caption" | "created_at"> & { album_id: string })[];
}

const HIDDEN = "nl-memories-hidden";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const isVideo = (url: string) => /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);

/** "On this day": posts and photos from today's date in earlier years. Shows nothing when there are none. */
export default function Memories() {
  const [day, setDay] = useState<Day | null>(null);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(HIDDEN) === today();
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!hidden) api.get<Day>(`/api/memories?date=${today()}`).then(setDay).catch(() => {});
  }, [hidden]);

  if (hidden || !day || (day.posts.length === 0 && day.photos.length === 0)) return null;
  const year = Number(day.date.slice(0, 4));
  const ago = (iso: string) => {
    const n = year - Number(iso.slice(0, 4));
    return tn(n, "1 year ago", "{n} years ago");
  };

  function hide() {
    try {
      localStorage.setItem(HIDDEN, today());
    } catch {
      // It comes back on the next visit, which is fine.
    }
    setHidden(true);
  }

  return (
    <section className="card space-y-3 p-4">
      <div className="flex items-center gap-2">
        <History size={18} className="text-primary-700" />
        <h2 className="flex-1 font-semibold">{t("On this day")}</h2>
        <button className="btn-ghost -mr-2 px-2" onClick={hide} aria-label={t("Hide for today")} title={t("Hide for today")}><X size={16} /></button>
      </div>
      {day.posts.map((p) => {
        const photos = p.media_urls.filter((u) => !isVideo(u)).slice(0, 4).map((u) => ({ src: sized(u, 480), video: false }));
        // Gifs, pictures and YouTube videos the words link to show as stills too.
        const linked = p.content ? linkedMedia(p.content) : [];
        for (const m of linked) {
          const src = mediaThumb(m);
          if (src && photos.length < 4) photos.push({ src, video: m.kind === "embed" });
        }
        const words = p.content && linked.length
          ? p.content.replace(URL_RE, (u) => (linked.some((m) => m.url === u) ? "" : u)).trim()
          : p.content;
        return (
          <Link key={p.id} to={`/app/posts/${p.id}`} className="block rounded-lg border border-ink-200 p-3 hover:border-primary-300">
            <p className="text-xs font-medium text-ink-500">{ago(p.created_at)} · {p.author.display_name || `${p.author.first_name} ${p.author.last_name}`.trim()}</p>
            {words && <p className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap">{words}</p>}
            {photos.length > 0 && (
              <div className="mt-2 flex gap-1.5">
                {photos.map(({ src, video }) => (
                  <span key={src} className="relative block h-20 w-20">
                    <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-20 w-20 rounded-md object-cover" />
                    {video && <PlayBadge small />}
                  </span>
                ))}
              </div>
            )}
          </Link>
        );
      })}
      {day.photos.length > 0 && (
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
          {day.photos.map((m) => (
            <Link key={m.id} to={`/app/albums/${m.album_id}`} className="group relative aspect-square overflow-hidden rounded-md bg-ink-200" title={m.caption ?? ago(m.created_at)}>
              {m.type === "video"
                ? <VideoTile url={m.url} className="h-full w-full object-cover" />
                : <img src={sized(m.url, 480)} alt={m.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />}
              <span className="absolute inset-x-0 bottom-0 bg-black/50 px-1 py-0.5 text-center text-[10px] text-white">{ago(m.created_at)}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
