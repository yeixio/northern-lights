import { useState } from "react";
import { Globe, Lock } from "lucide-react";
import type { Author } from "../lib/types";
import MentionInput from "./MentionInput";
import { t } from "../lib/i18n";

/** Edits a post's words and who can see it, in place of the post's text. */
export default function PostEditor({ content, isPublic, hasMedia, people = [], forCircle = false, onSave, onCancel }: {
  /** A post for a circle can't be put on the public page, so the choice isn't offered. */
  forCircle?: boolean;
  /** Members to suggest after "@". */
  people?: Author[];
  content: string;
  isPublic: boolean;
  hasMedia: boolean;
  onSave: (content: string, isPublic: boolean) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(content);
  const [open, setOpen] = useState(isPublic);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(text, open);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-2">
      <MentionInput multiline className="input min-h-24 resize-y" autoFocus maxLength={10_000} value={text} onChange={setText} people={people} />
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {!forCircle && (
          <button type="button" className="btn-secondary" onClick={() => setOpen(!open)} title={open ? t("Shown on the public page") : t("Only members can see this")}>
            {open ? <Globe size={16} /> : <Lock size={16} />} {open ? t("Public") : t("Members only")}
          </button>
        )}
        <button type="button" className="btn-secondary ml-auto" onClick={onCancel}>{t("Cancel")}</button>
        <button className="btn-primary" disabled={busy || (!text.trim() && !hasMedia)}>{t("Save")}</button>
      </div>
    </form>
  );
}
