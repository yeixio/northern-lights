import { useState } from "react";
import { Globe, Lock } from "lucide-react";

/** Edits a post's words and who can see it, in place of the post's text. */
export default function PostEditor({ content, isPublic, hasMedia, onSave, onCancel }: {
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
      <textarea className="input min-h-24 resize-y" autoFocus maxLength={10_000} value={text} onChange={(e) => setText(e.target.value)} />
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary" onClick={() => setOpen(!open)} title={open ? "Shown on the public page" : "Only members can see this"}>
          {open ? <Globe size={16} /> : <Lock size={16} />} {open ? "Public" : "Members only"}
        </button>
        <button type="button" className="btn-secondary ml-auto" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" disabled={busy || (!text.trim() && !hasMedia)}>Save</button>
      </div>
    </form>
  );
}
