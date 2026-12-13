import { useEffect, useState } from "react";
import type { Circle } from "../lib/types";
import MentionInput from "../components/MentionInput";
import { useSitePeople } from "./people";
import { X } from "lucide-react";
import Avatar from "../components/Avatar";
import ImagePicker from "../components/ImagePicker";
import { call, uploadEach, withSiteAuthor, type Site } from "./sites";
import { t } from "../lib/i18n";
import FilePreview from "../components/FilePreview";
import UploadBar from "../components/UploadBar";
import type { UploadProgress } from "../lib/upload";
import { sendInBackground, sendsInBackground } from "./background";

const LAST = "nl-hub-post-to";

function lastUsed(sites: Site[]) {
  try {
    const url = localStorage.getItem(LAST);
    return sites.find((s) => s.url === url) ?? sites[0];
  } catch {
    return sites[0];
  }
}

/** Write a post on one of the sites, chosen with "Post to". */
export default function HubComposer({ sites, onPosted }: { sites: Site[]; onPosted: (site: Site) => void }) {
  const [siteUrl, setSiteUrl] = useState(() => lastUsed(sites)?.url);
  const site = sites.find((s) => s.url === siteUrl) ?? sites[0];
  const [content, setContent] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The circles on the chosen site. A site from before circles has none.
  const [circles, setCircles] = useState<Circle[]>([]);
  const [circleId, setCircleId] = useState("");
  useEffect(() => {
    setCircles([]);
    setCircleId("");
    if (!site) return;
    let on = true;
    call<Circle[]>(site, "GET", "/api/circles").then((list) => on && setCircles(list)).catch(() => {});
    return () => {
      on = false;
    };
  }, [site?.url]); // only when another site is chosen

  if (!site) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!content.trim() && files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      if (files.length && sendsInBackground(site)) {
        // The post goes up now; the phone sends its photos and videos after,
        // even with the app closed, and they appear in it as they arrive.
        const post = await call<{ id: string }>(site, "POST", "/api/posts", { content, media_urls: [], pending_media: files.length, ...(circleId && { circle_id: circleId }) });
        await sendInBackground(site, files, { post: post.id }, setProgress);
      } else {
        let media_urls: string[] = [];
        if (files.length) {
          media_urls = (await uploadEach(site, files, setProgress)).map((u) => u.url);
        }
        await call(site, "POST", "/api/posts", { content, media_urls, ...(circleId && { circle_id: circleId }) });
      }
      try {
        localStorage.setItem(LAST, site.url);
      } catch {
        // Remembering the choice is only a convenience.
      }
      setContent("");
      setFiles([]);
      onPosted(site);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const people = useSitePeople(site, content.includes("@"));

  return (
    <form onSubmit={submit} className="card space-y-3 p-4">
      <div className="flex gap-3">
        <Avatar profile={withSiteAuthor(site, site.user)} />
        <MentionInput
          multiline
          className="input min-h-20 resize-y"
          placeholder={t("What's on your mind, {0}?", [site.user.first_name || "friend"])}
          value={content}
          onChange={setContent}
          people={people}
        />
      </div>
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <div key={i} className="relative">
              <FilePreview file={f} className="h-20 w-20 rounded-lg object-cover" />
              <button
                type="button"
                className="absolute -top-2 -right-2 rounded-full bg-black/70 p-0.5 text-white"
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
                aria-label={t("Remove")}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <ImagePicker multiple onPick={(picked) => setFiles([...files, ...picked])} />
        {sites.length > 1 && (
          <label className="flex items-center gap-2 text-sm text-ink-600">
            {t("Post to")}
            <select className="input w-auto py-1.5" value={site.url} onChange={(e) => setSiteUrl(e.target.value)}>
              {sites.map((s) => <option key={s.url} value={s.url}>{s.info.name}</option>)}
            </select>
          </label>
        )}
        {circles.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-ink-600">
            {t("Who sees it")}
            <select className="input w-auto max-w-40 py-1.5" value={circleId} onChange={(e) => setCircleId(e.target.value)}>
              <option value="">{t("All members")}</option>
              {circles.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        <button className="btn-primary ml-auto" disabled={busy}>
          {busy ? t("Posting…") : t("Post")}
        </button>
      </div>
      <UploadBar progress={progress} />
    </form>
  );
}
