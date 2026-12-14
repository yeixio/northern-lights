import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, MessageCircle, Star, Trash2 } from "lucide-react";
import ImagePicker from "../../components/ImagePicker";
import Spinner from "../../components/Spinner";
import { sized } from "../../lib/media";
import type { AlbumWithMedia, Media, MediaComment } from "../../lib/types";
import SiteBadge from "../SiteBadge";
import { abs, call, uploadEach, useSites, withSiteAuthor } from "../sites";
import Lightbox from "../../components/Lightbox";
import PhotoComments, { type PhotoRequest } from "../../components/PhotoComments";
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
  const [openAt, setOpenAt] = useState<number | null>(null);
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

  // A photo's comments come from its own site, with avatars loading from there too.
  const comments = Boolean(site?.info.features.includes("photo-comments"));
  const photoRequest = useMemo<PhotoRequest | null>(() => (site && comments ? async (method, path, body) => {
    const res = await call<unknown>(site, method, path, body);
    return method === "GET" ? (res as MediaComment[]).map((c) => ({ ...c, author: withSiteAuthor(site, c.author) })) : res;
  } : null), [site?.url, site?.token, comments]); // eslint-disable-line react-hooks/exhaustive-deps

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
        {album.media.map((m, i) => (
          <button key={m.id} className="relative aspect-square overflow-hidden rounded-lg bg-ink-200" onClick={() => setOpenAt(i)}>
            {m.type === "video"
              ? <VideoTile url={m.url} className="h-full w-full object-cover" />
              : <img src={sized(m.url, 480)} alt={m.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />}
            {!!m.comment_count && (
              <span className="pointer-events-none absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white">
                <MessageCircle size={12} /> {m.comment_count}
              </span>
            )}
          </button>
        ))}
      </div>
      {openAt !== null && album.media[openAt] && (() => {
        const open: Media = album.media[openAt];
        const close = () => setOpenAt(null);
        return (
          <Lightbox
            items={album.media.map((m) => ({ src: m.type === "video" ? m.url : sized(m.url, 1920), type: m.type === "video" ? "video" : "image", alt: m.caption ?? "" }))}
            index={openAt}
            onIndex={setOpenAt}
            onClose={close}
            aside={(
              <div className="space-y-3">
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    {open.type !== "video" && (
                      <button className="btn-secondary" onClick={() => void run(() => call(site, "PATCH", `/api/albums/${id}`, { cover_url: plain(open.url) }))}>
                        <Star size={16} /> {t("Use as cover")}
                      </button>
                    )}
                    <button className="btn-danger" onClick={() => void run(() => call(site, "DELETE", `/api/media/${open.id}`)).then(close)}>
                      <Trash2 size={16} /> {t("Delete")}
                    </button>
                  </div>
                )}
                {!photoRequest && open.caption && <p className="text-sm whitespace-pre-wrap">{open.caption}</p>}
                {photoRequest && (
                  <PhotoComments
                    key={open.id}
                    mediaId={open.id}
                    caption={open.caption}
                    info={open.from_facebook}
                    me={site.user}
                    request={photoRequest}
                    onCount={(n) => setAlbum((a) => a && { ...a, media: a.media.map((m) => (m.id === open.id ? { ...m, comment_count: n } : m)) })}
                  />
                )}
              </div>
            )}
          />
        );
      })()}
    </div>
  );
}
