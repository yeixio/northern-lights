import { sized } from "../../lib/media";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, MessageCircle, Star, Trash2, X } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { uploadFiles } from "../../lib/storage";
import { useAuth } from "../../auth/AuthProvider";
import type { AlbumWithMedia, Album, Media } from "../../lib/types";
import ImagePicker from "../../components/ImagePicker";
import Spinner from "../../components/Spinner";
import { t } from "../../lib/i18n";
import VideoTile from "../../components/VideoTile";
import UploadBar from "../../components/UploadBar";
import PhotoComments from "../../components/PhotoComments";
import type { UploadProgress } from "../../lib/upload";

export default function AlbumManage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [album, setAlbum] = useState<AlbumWithMedia | null>(null);
  const [open, setOpen] = useState<Media | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canEdit = !!user && (album?.owner_id === user.id || user.is_admin);

  const load = useCallback(async () => setAlbum(await api.get<AlbumWithMedia>(`/api/albums/${id}`)), [id]);
  useEffect(() => void load(), [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function upload(files: File[]) {
    setBusy(true);
    await run(async () => {
      const uploaded = await uploadFiles(files, setProgress);
      await api.post(`/api/albums/${id}/media`, { items: uploaded });
    });
    setBusy(false);
  }

  const update = (patch: Partial<Album>) => run(() => api.patch(`/api/albums/${id}`, patch));

  async function deleteAlbum() {
    if (!confirm(t("Delete this album and all its photos?"))) return;
    await api.del(`/api/albums/${id}`);
    navigate("/app/albums");
  }

  if (!album) return <Spinner full />;

  return (
    <div className="space-y-4">
      <Link to="/app/albums" className="inline-flex items-center gap-1 text-sm text-ink-600 hover:underline"><ArrowLeft size={16} /> {t("Albums")}</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{album.title}</h1>
          {album.description && <p className="text-ink-600">{album.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <ImagePicker multiple label={busy ? t("Uploading…") : t("Add photos")} onPick={upload} />
          {canEdit && (
            <>
              <label className="btn-secondary cursor-pointer">
                <input type="checkbox" checked={album.is_public} onChange={(e) => update({ is_public: e.target.checked })} /> {t("Public")}
              </label>
              <button className="btn-secondary" onClick={() => {
                const d = prompt(t("Album description"), album.description ?? "");
                if (d !== null) void update({ description: d || null });
              }}>{t("Describe")}</button>
              <button className="btn-danger" onClick={deleteAlbum} aria-label={t("Delete album")}><Trash2 size={16} /></button>
            </>
          )}
        </div>
      </div>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {progress ? <UploadBar progress={progress} /> : busy && <Spinner />}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {album.media.map((m) => (
          <div key={m.id} className="group relative aspect-square overflow-hidden rounded-lg bg-ink-200">
            <button className="h-full w-full" onClick={() => setOpen(m)}>
              {m.type === "video"
                ? <VideoTile url={m.url} className="h-full w-full object-cover" />
                : <img src={sized(m.url, 480)} alt={m.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />}
            </button>
            {!!m.comment_count && (
              <span className="pointer-events-none absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white">
                <MessageCircle size={12} /> {m.comment_count}
              </span>
            )}
            {canEdit && (
              <div className="absolute inset-x-0 top-0 flex justify-end gap-1 p-1 opacity-0 transition group-hover:opacity-100">
                {m.type !== "video" && (
                  <button onClick={() => update({ cover_url: m.url })} className="rounded bg-black/60 p-1 text-white" title={t("Use as cover")}>
                    <Star size={16} fill={album.cover_url === m.url ? "currentColor" : "none"} />
                  </button>
                )}
                <button onClick={() => run(() => api.del(`/api/media/${m.id}`))} className="rounded bg-black/60 p-1 text-white" title={t("Delete")}>
                  <Trash2 size={16} />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      {open && (
        <div className="fixed inset-0 z-50 flex flex-col items-stretch bg-black/90 lg:flex-row" onClick={() => setOpen(null)}>
          <div className="flex min-h-0 flex-1 items-center justify-center p-4">
            {open.type === "video"
              ? <video src={open.url} controls autoPlay className="max-h-[60vh] max-w-full lg:max-h-[90vh]" onClick={(e) => e.stopPropagation()} />
              : <img src={sized(open.url, 1920)} alt={open.caption ?? ""} className="max-h-[60vh] max-w-full object-contain lg:max-h-[90vh]" />}
          </div>
          {user && (
            <div className="max-h-[40vh] overflow-auto bg-white p-4 text-ink-900 lg:max-h-none lg:w-96" onClick={(e) => e.stopPropagation()}>
              <PhotoComments
                key={open.id}
                mediaId={open.id}
                caption={open.caption}
                info={open.from_facebook}
                me={user}
                onCount={(n) => setAlbum((a) => a && { ...a, media: a.media.map((m) => (m.id === open.id ? { ...m, comment_count: n } : m)) })}
              />
            </div>
          )}
          <button className="absolute top-4 right-4 rounded-full bg-black/60 p-1 text-white" aria-label={t("Close")}><X /></button>
        </div>
      )}
    </div>
  );
}
