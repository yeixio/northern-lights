import { useEffect, useState } from "react";
import { Globe, Lock, Users, X } from "lucide-react";
import { api, errorText } from "../lib/api";
import { uploadFiles } from "../lib/storage";
import { useAuth } from "../auth/AuthProvider";
import Avatar from "./Avatar";
import ImagePicker from "./ImagePicker";
import MentionInput from "./MentionInput";
import { usePeople } from "../lib/people";
import type { Circle } from "../lib/types";
import { t } from "../lib/i18n";
import FilePreview from "./FilePreview";
import UploadBar from "./UploadBar";
import type { UploadProgress } from "../lib/upload";

export default function PostComposer({ onPosted, circles = [], circleId = null }: {
  onPosted: () => void;
  /** The member's circles, to choose who the post is for. */
  circles?: Circle[];
  /** The circle picked to begin with, when the feed shows one circle. */
  circleId?: string | null;
}) {
  const { user } = useAuth();
  const people = usePeople();
  const [content, setContent] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [isPublic, setIsPublic] = useState(false);
  const [forCircle, setForCircle] = useState(circleId);
  useEffect(() => setForCircle(circleId), [circleId]);
  const circle = circles.find((c) => c.id === forCircle) ?? null;
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!content.trim() && files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const uploaded = await uploadFiles(files, setProgress);
      await api.post("/api/posts", { content, media_urls: uploaded.map((u) => u.url), is_public: isPublic && !circle, circle_id: circle?.id ?? null });
      setContent("");
      setFiles([]);
      setIsPublic(false);
      onPosted();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-3 p-4">
      <div className="flex gap-3">
        <Avatar profile={user} />
        <MentionInput
          multiline
          className="input min-h-20 resize-y"
          placeholder={t("What's on your mind, {0}?", [user?.first_name || "friend"])}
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
        {circles.length > 0 && (
          <label className="btn-secondary cursor-pointer gap-1.5 py-0 pr-1" title={t("Who sees this post")}>
            <Users size={16} />
            <select
              className="max-w-40 cursor-pointer truncate bg-transparent py-2 pr-1 outline-none"
              aria-label={t("Who sees this post")}
              value={circle?.id ?? ""}
              onChange={(e) => setForCircle(e.target.value || null)}
            >
              <option value="">{t("All members")}</option>
              {circles.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        {!circle && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setIsPublic(!isPublic)}
            title={isPublic ? t("Shown on the public page") : t("Only members can see this")}
          >
            {isPublic ? <Globe size={16} /> : <Lock size={16} />}
            {isPublic ? t("Public") : t("Members only")}
          </button>
        )}
        <button className="btn-primary ml-auto" disabled={busy}>
          {busy ? t("Posting…") : t("Post")}
        </button>
      </div>
      <UploadBar progress={progress} />
    </form>
  );
}
