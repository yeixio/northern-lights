import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Images } from "lucide-react";
import Spinner from "../../components/Spinner";
import { sized } from "../../lib/media";
import type { Album } from "../../lib/types";
import SiteBadge from "../SiteBadge";
import { abs, call, useSites, type Site } from "../sites";
import { t } from "../../lib/i18n";

export const albumLink = (site: Site, id: string) => `/album?site=${encodeURIComponent(site.url)}&id=${encodeURIComponent(id)}`;

/** The photo albums of every site, newest first, and a way to start one. */
export default function HubAlbums() {
  const sites = useSites().filter((s) => !s.signedOut);
  const [albums, setAlbums] = useState<{ site: Site; album: Album }[] | null>(null);
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState(sites[0]?.url ?? "");
  const [error, setError] = useState<string | null>(null);

  const key = sites.map((s) => s.url).join("|");
  const load = useCallback(async () => {
    const lists = await Promise.all(sites.map(async (site) => {
      const rows = await call<Album[]>(site, "GET", "/api/albums").catch(() => []);
      return rows.map((album) => ({ site, album }));
    }));
    setAlbums(lists.flat().sort((a, b) => (a.album.created_at < b.album.created_at ? 1 : -1)));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const site = sites.find((s) => s.url === target) ?? sites[0];
    if (!site || !title.trim()) return;
    setError(null);
    try {
      await call(site, "POST", "/api/albums", { title });
      setTitle("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <h1 className="text-2xl font-semibold">{t("Albums")}</h1>
      <form onSubmit={create} className="card flex flex-wrap items-center gap-2 p-4">
        <input className="input min-w-40 flex-1" placeholder={t("New album title")} value={title} onChange={(e) => setTitle(e.target.value)} />
        {sites.length > 1 && (
          <select className="input w-auto max-w-[45%]" aria-label={t("On which site")} value={target} onChange={(e) => setTarget(e.target.value)}>
            {sites.map((s) => <option key={s.url} value={s.url}>{s.info.name}</option>)}
          </select>
        )}
        <button className="btn-primary" disabled={!title.trim()}>{t("Create")}</button>
        {error && <p className="w-full text-sm text-rose-600">{error}</p>}
      </form>
      {!albums && <div className="flex justify-center p-6"><Spinner /></div>}
      {albums?.length === 0 && <p className="py-8 text-center text-ink-500">{t("No albums yet.")}</p>}
      <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3">
        {albums?.map(({ site, album }) => (
          <Link key={`${site.url} ${album.id}`} to={albumLink(site, album.id)} className="group block text-ink-900">
            <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-ink-200 shadow-sm ring-1 ring-ink-950/5">
              {album.cover_url
                ? <img src={sized(abs(site, album.cover_url), 480)!} alt="" loading="lazy" className="h-full w-full object-cover transition group-hover:scale-105" />
                : <div className="flex h-full items-center justify-center text-ink-400"><Images size={28} /></div>}
            </div>
            <div className="mt-2 truncate font-semibold">{album.title}</div>
            <div className="text-xs text-ink-500"><SiteBadge site={site} link={false} /></div>
          </Link>
        ))}
      </div>
    </div>
  );
}
