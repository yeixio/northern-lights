import { useState } from "react";
import { Download } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { closeLive } from "../../lib/live";
import { useAuth } from "../../auth/AuthProvider";
import { useSite } from "../../lib/site";
import DeleteAccount from "../../components/DeleteAccount";
import TwoStep from "../../components/TwoStep";
import { t } from "../../lib/i18n";

/** A member's own account: password, a copy of their data, and deleting the account. */
export default function Account() {
  const { user, refresh } = useAuth();
  const { settings } = useSite();
  const siteName = settings?.site_name ?? t("this site");
  const [form, setForm] = useState({ current: "", password: "" });
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setNote(null);
    try {
      await api.post("/api/auth/password", form);
      setForm({ current: "", password: "" });
      setNote({ ok: true, text: t("Your password is changed.") });
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    }
  }

  async function deleteAccount(password: string, keep_posts: boolean) {
    await api.post("/api/me/delete", { password, keep_posts });
    closeLive();
    await refresh(); // no longer signed in, so this lands on the public page
  }

  return (
    <div className="max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Account")}</h1>
        <p className="mt-1 text-ink-500">{t("Signed in as {0}.", [user?.email])}</p>
      </div>

      <section className="card space-y-3 p-6">
        <h2 className="font-semibold">{t("Change password")}</h2>
        <form onSubmit={changePassword} className="space-y-2">
          <input className="input" type="password" required autoComplete="current-password" placeholder={t("Current password")} value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />
          <input className="input" type="password" required minLength={8} autoComplete="new-password" placeholder={t("New password")} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          {note && <p className={`text-sm ${note.ok ? "text-primary-700" : "text-rose-600"}`}>{note.text}</p>}
          <button className="btn-primary">{t("Change password")}</button>
        </form>
      </section>

      <section className="card space-y-3 p-6">
        <h2 className="font-semibold">{t("Two-step sign-in")}</h2>
        <TwoStep on={Boolean(user?.two_step)} onChange={refresh} />
      </section>

      <section className="card space-y-3 p-6">
        <h2 className="font-semibold">{t("Download my data")}</h2>
        <p className="text-sm text-ink-600">
          {t("A file with your profile, posts, comments, messages and albums, and links to your photos and videos.")}
        </p>
        <a className="btn-secondary" href="/api/me/export" download><Download size={16} /> {t("Download")}</a>
      </section>

      <section className="card space-y-3 border-rose-200 p-6">
        <h2 className="font-semibold text-rose-700">{t("Delete my account")}</h2>
        <DeleteAccount siteName={siteName} onDelete={deleteAccount} />
      </section>
    </div>
  );
}
