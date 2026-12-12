import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, errorText } from "../../lib/api";
import { useAuth } from "../../auth/AuthProvider";
import Spinner from "../../components/Spinner";
import SiteLogo from "../../components/SiteLogo";
import type { InviteInfo } from "../../lib/types";
import { t, tn } from "../../lib/i18n";

/**
 * Three account forms that share a layout:
 *  - setup:   first run, creates the admin account
 *  - welcome: accepting an invite link (/welcome?token=…)
 *  - reset:   choosing a new password from a reset link (/reset-password?token=…)
 */
export default function SetPassword({ mode }: { mode: "setup" | "welcome" | "reset" }) {
  const { refresh, needsSetup, setupNeedsLink, loading } = useAuth();
  const navigate = useNavigate();
  const token = useSearchParams()[0].get("token") ?? "";
  const [invite, setInvite] = useState<InviteInfo | null | undefined>(undefined);
  const [waiting, setWaiting] = useState(false);
  const [email, setEmail] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState<{ members: number; posts: number; files: number } | null>(null);

  useEffect(() => {
    if (mode !== "welcome") return;
    api.get<InviteInfo>(`/api/auth/invitations/${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch(() => setInvite(null));
  }, [mode, token]);

  if (loading || (mode === "welcome" && invite === undefined)) return <Spinner full />;
  if (restored) {
    return (
      <div className="mx-auto max-w-sm px-4 py-24 text-center">
        <SiteLogo className="mx-auto mb-6 h-12 w-12 drop-shadow-lg" />
        <h1 className="text-xl font-semibold">{t("Your site is back")}</h1>
        <p className="mt-2 text-ink-600">
          {t("Restored: {0}.", [[tn(restored.members, "1 member", "{n} members"), tn(restored.posts, "1 post", "{n} posts"), tn(restored.files, "1 file", "{n} files")].join(", ")])}{" "}
          {t("Everyone signs in with the email and password they had before.")}
        </p>
        <a className="btn-primary mt-6" href="/login">{t("Sign in")}</a>
      </div>
    );
  }
  if (mode === "setup" && !needsSetup) {
    return <p className="p-12 text-center text-ink-500">{t("This site is already set up.")} <a className="underline" href="/login">{t("Sign in")}</a>.</p>;
  }
  if (mode === "setup" && setupNeedsLink && !token) {
    return <p className="p-12 text-center text-ink-500">{t("This site is waiting for its owner. Open the setup link from your welcome email.")}</p>;
  }
  if (mode === "welcome" && !invite) {
    return <p className="p-12 text-center text-ink-500">{t("This invite has expired or was already used. Ask for a new one.")}</p>;
  }
  if (waiting) {
    return (
      <div className="mx-auto max-w-sm px-4 py-24 text-center">
        <SiteLogo className="mx-auto mb-6 h-12 w-12 drop-shadow-lg" />
        <h1 className="text-xl font-semibold">{t("Thanks, {0}!", [first])}</h1>
        <p className="mt-2 text-ink-600">{t("An admin will look at your request to join. Once they approve it, sign in with the email and password you just chose.")}</p>
      </div>
    );
  }
  if (mode === "reset" && !token) {
    return <p className="p-12 text-center text-ink-500">{t("This reset link is incomplete. Ask for a new one.")}</p>;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError(t("Use at least 8 characters."));
    setBusy(true);
    setError(null);
    try {
      if (mode === "setup") {
        await api.post("/api/auth/setup", { email, password, first_name: first, last_name: last, setup_token: token || undefined });
      } else if (mode === "welcome") {
        const res = await api.post<{ pending?: boolean }>("/api/auth/invitations/accept", {
          token, password, first_name: first, last_name: last, ...(invite?.shared && { email }),
        });
        if (res.pending) return setWaiting(true);
      } else {
        await api.post("/api/auth/password/reset", { token, password });
      }
      await refresh();
      navigate(mode === "setup" ? "/" : "/app", { replace: true });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  // Moving a site: the backup file is sent as it is, and the site fills itself from it.
  async function restore(file: File | undefined) {
    if (!file) return;
    setRestoring(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/restore${token ? `?setup_token=${encodeURIComponent(token)}` : ""}`, {
        method: "POST", body: file, headers: { "Content-Type": "application/gzip" },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? t("Could not restore ({0})", [res.status]));
      setRestored(data);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRestoring(false);
    }
  }

  const title = {
    setup: t("Set up your site"),
    welcome: t("Welcome! Create your account"),
    reset: t("Choose a new password"),
  }[mode];

  return (
    <div className="bg-gradient-to-b from-primary-50 to-ink-50 px-4 py-16 sm:py-24">
      <div className="mx-auto max-w-sm">
      <SiteLogo className="mx-auto mb-6 h-12 w-12 drop-shadow-lg" />
      <form onSubmit={submit} className="card space-y-4 p-7 shadow-xl">
        <div>
          <h1 className="text-xl font-semibold">{title}</h1>
          {mode === "setup" && <p className="mt-1 text-sm text-ink-500">{t("This first account is the site admin.")}</p>}
          {mode === "welcome" && invite!.email && <p className="mt-1 text-sm text-ink-500">{t("Joining as {0}", [invite!.email])}</p>}
          {mode === "welcome" && invite!.needs_approval && <p className="mt-1 text-sm text-ink-500">{t("An admin approves each new member before they can sign in.")}</p>}
          {invite?.message && <p className="mt-3 rounded-lg bg-ink-100 p-3 text-sm italic">“{invite.message}”</p>}
        </div>
        {(mode === "setup" || invite?.shared) && (
          <input className="input" type="email" required placeholder={t("Email")} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        )}
        {mode !== "reset" && (
          <div className="grid grid-cols-2 gap-2">
            <input className="input" required placeholder={t("First name")} value={first} onChange={(e) => setFirst(e.target.value)} />
            <input className="input" required placeholder={t("Last name")} value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
        )}
        <input className="input" type="password" required minLength={8} placeholder={t("Password (8+ characters)")} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary w-full" disabled={busy || restoring}>{t("Continue")}</button>
      </form>
      {mode === "setup" && (
        <div className="mt-6 text-center text-sm text-ink-500">
          <p>{t("Moving a site, or bringing one back?")}</p>
          <label className={`mt-1 inline-block cursor-pointer font-medium text-primary-700 underline ${restoring ? "pointer-events-none opacity-60" : ""}`}>
            {restoring ? t("Restoring. Keep this page open…") : t("Restore from a backup")}
            <input type="file" accept=".gz,.tgz,.enc,application/gzip" className="sr-only" disabled={restoring} onChange={(e) => void restore(e.target.files?.[0])} />
          </label>
        </div>
      )}
      </div>
    </div>
  );
}
