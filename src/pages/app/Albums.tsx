import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Download } from "lucide-react";
import { api } from "../../lib/api";
import type { Album } from "../../lib/types";
import AlbumGrid from "../../components/AlbumGrid";
import { t } from "../../lib/i18n";

export default function Albums() {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [title, setTitle] = useState("");
  const [isPublic, setIsPublic] = useState(false);

  const load = () => api.get<Album[]>("/api/albums").then(setAlbums);
  useEffect(() => void load(), []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    await api.post("/api/albums", { title, is_public: isPublic });
    setTitle("");
    await load();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("Albums")}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="flex items-center gap-1 text-ink-500"><Download size={16} /> {t("Import from")}</span>
          <Link to="/app/import/facebook" className="btn-secondary">Facebook</Link>
          <Link to="/app/import/instagram" className="btn-secondary">Instagram</Link>
          <Link to="/app/import/google-photos" className="btn-secondary">{t("Google Photos")}</Link>
        </div>
      </div>
      <form onSubmit={create} className="card flex flex-wrap items-center gap-2 p-4">
        <input className="input flex-1" placeholder={t("New album title")} value={title} onChange={(e) => setTitle(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} /> {t("Show on public page")}
        </label>
        <button className="btn-primary" disabled={!title.trim()}>{t("Create")}</button>
      </form>
      <AlbumGrid albums={albums} base="/app/albums" />
    </div>
  );
}
