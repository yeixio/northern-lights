import { useState } from "react";
import { t } from "../lib/i18n";

/**
 * The form that deletes the signed-in member's account on one site. Used on
 * the website's Account page and, per site, in the app.
 */
export default function DeleteAccount({ siteName, onDelete, onCancel }: {
  siteName: string;
  onDelete: (password: string, keepPosts: boolean) => Promise<void>;
  onCancel?: () => void;
}) {
  const [password, setPassword] = useState("");
  const [keepPosts, setKeepPosts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!confirm(t("Delete your account on {0} for good? This can't be undone.", [siteName]))) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(password, keepPosts);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const option = "flex cursor-pointer items-start gap-3 rounded-lg border border-ink-200 p-3 text-sm has-checked:border-primary-500 has-checked:bg-primary-50";
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-ink-600">{t("Deleting your account on {0} removes your profile, your messages and your sign-ins right away. You would need a new invitation to come back.", [siteName])}</p>
      <div className="space-y-2">
        <label className={option}>
          <input type="radio" name="keep" className="mt-1" checked={!keepPosts} onChange={() => setKeepPosts(false)} />
          <span><span className="block font-medium">{t("Delete everything")}</span>
            <span className="text-ink-500">{t("Your posts, comments, likes, photos and videos are removed too.")}</span></span>
        </label>
        <label className={option}>
          <input type="radio" name="keep" className="mt-1" checked={keepPosts} onChange={() => setKeepPosts(true)} />
          <span><span className="block font-medium">{t("Leave my posts and photos")}</span>
            <span className="text-ink-500">{t("They stay for the others, shown as from a \"Former member\" with no name or photo.")}</span></span>
        </label>
      </div>
      <input className="input" type="password" required autoComplete="current-password" placeholder={t("Your password, to confirm")} value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <div className="flex justify-end gap-2">
        {onCancel && <button type="button" className="btn-secondary" onClick={onCancel}>{t("Cancel")}</button>}
        <button className="btn-danger" disabled={busy || !password}>{t("Delete my account")}</button>
      </div>
    </form>
  );
}
