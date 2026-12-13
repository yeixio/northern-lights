import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Star, Trash2, X } from "lucide-react";
import ImagePicker from "../../components/ImagePicker";
import Spinner from "../../components/Spinner";
import { sized } from "../../lib/media";
import type { AlbumWithMedia, Media } from "../../lib/types";
import SiteBadge from "../SiteBadge";
import { abs, call, uploadEach, useSites } from "../sites";
import { t } from "../../lib/i18n";
import VideoTile from "../../components/VideoTile";
import UploadBar from "../../components/UploadBar";
import type { UploadProgress } from "../../lib/upload";
import { sendInBackground, sendsInBackground } from "../background";

/** One album's photos and videos, and adding to it. /album?site=<site url>&id=<album id> */
export default function HubAlbum() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const site = useSites().find((s) => s.url === params.get("site") && !s.signedOut);
  const id = params.get("id");
  const [album, setAlbum] = useState<AlbumWithMedia | null>(null);
  const [open, setOpen] = useState<Media | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit = Boolean(site && album && (album.owner_id === site.user.id || site.user.is_admin));

  const load = useCallback(async () => {
    if (!site || !id) return setError(t("This album is no longer here."));
    const a = await call<AlbumWithMedia>(site, "GET", `/api/albums/${id}`);
    setAlbum({ ...a, media: a.media.map((m) => ({ ...m, url: abs(site, m.url)! })) });
  }, [site?.url, site?.token, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void load().catch((err) => setError((err as Error).message)), [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function upload(files: File[]) {
    if (!site || files.length === 0) return;
    setBusy(true);
    await run(async () => {
      if (sendsInBackground(site)) {
        // The phone sends them, even with the app closed; the site adds each one when it arrives.
        await sendInBackground(site, files, { album: id! }, setProgress);
        setSending(true);
        return;
      }
      const items = await uploadEach(site, files, setProgress);
      await call(site, "POST", `/api/albums/${id}/media`, { items });
    });
    setBusy(false);
  }

  if (!site || !album) {
    return <div className="mx-auto max-w-3xl">{error ? <p className="card p-6 text-center text-ink-500">{error}</p> : <Spinner full />}</div>;
  }
  // What the site stores for a photo: its plain "/files/…" link, without the app's signature.
  const plain = (url: string) => url.replace(site.url, "").replace(/\?.*$/, "");

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link to="/albums" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft size={16} /> {t("Albums")}</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold break-words">{album.title}</h1>
          {album.description && <p className="text-ink-600">{album.description}</p>}
          <div className="text-xs text-ink-500"><SiteBadge site={site} /></div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ImagePicker multiple label={busy ? t("Uploading…") : t("Add photos")} onPick={(files) => void upload(files)} />
          {canEdit && (
            <button
              className="btn-danger"
              aria-label={t("Delete album")}
              onClick={() => {
                if (confirm(t("Delete this album and all its photos?"))) void call(site, "DELETE", `/api/albums/${id}`).then(() => navigate("/albums"), (err) => setError((err as Error).message));
              }}
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </div>
      <UploadBar progress={progress} />
      {sending && !progress && (
        <p className="text-sm text-ink-500" role="status">{t("Sending in the background. You can close the app; they'll show up here as they arrive.")}</p>
      )}
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {album.media.length === 0 && <p className="py-8 text-center text-ink-500">{t("No photos yet. Add the first ones!")}</p>}
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {album.media.map((m) => (
          <button key={m.id} className="aspect-square overflow-hidden rounded-lg bg-ink-200" onClick={() => setOpen(m)}>
            {m.type === "video"
              ? <VideoTile url={m.url} className="h-full w-full object-cover" />
              : <img src={sized(m.url, 480)} alt={m.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />}
          </button>
        ))}
      </div>
      {open && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/90 p-4 pt-[max(1rem,env(safe-area-inset-top))]" onClick={() => setOpen(null)}>
          <button className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 text-white" aria-label={t("Close")}><X /></button>
          {open.type === "video"
            ? <video src={open.url} controls autoPlay className="max-h-[75vh] max-w-full" onClick={(e) => e.stopPropagation()} />
            : <img src={sized(open.url, 1920)} alt={open.caption ?? ""} className="max-h-[75vh] max-w-full object-contain" />}
          {open.caption && <p className="text-center text-sm text-white">{open.caption}</p>}
          {canEdit && (
            <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
              {open.type !== "video" && (
                <button className="btn-secondary" onClick={() => void run(() => call(site, "PATCH", `/api/albums/${id}`, { cover_url: plain(open.url) })).then(() => setOpen(null))}>
                  <Star size={16} /> {t("Use as cover")}
                </button>
              )}
              <button className="btn-danger" onClick={() => void run(() => call(site, "DELETE", `/api/media/${open.id}`)).then(() => setOpen(null))}>
                <Trash2 size={16} /> {t("Delete")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
