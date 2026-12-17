import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { api, errorText } from "../../lib/api";
import { useAuth } from "../../auth/AuthProvider";
import { useSite } from "../../lib/site";
import SiteLogo from "../../components/SiteLogo";
import Spinner from "../../components/Spinner";
import { t } from "../../lib/i18n";
import { WhatIsNorthernLights, WhileYouWait } from "../../components/GetYourOwn";

/**
 * Joining from the public page, when Site settings allow it: asking an admin
 * ("request"), or making an account straight away ("open").
 */
export default function Join() {
  const { user, needsSetup, refresh } = useAuth();
  const { settings } = useSite();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (needsSetup) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to="/app" replace />;
  if (!settings) return <Spinner full />;
  const mode = settings.signup_mode ?? "invite";
  const asking = mode === "request";
  const getYourOwn = settings.show_get_your_own !== false;

  if (mode === "invite") {
    return (
      <div className="mx-auto max-w-sm px-4 py-24 text-center">
        <SiteLogo className="mx-auto mb-6 h-12 w-12 drop-shadow-lg" />
        <h1 className="text-xl font-semibold">{t("This site is invite-only")}</h1>
        <p className="mt-2 text-ink-600">{t("Ask a member to invite you.")}</p>
        <Link className="btn-secondary mt-6" to="/login">{t("Sign in")}</Link>
        {getYourOwn && <WhatIsNorthernLights />}
      </div>
    );
  }
  if (waiting) {
    return (
      <div className="mx-auto max-w-sm px-4 py-24 text-center">
        <SiteLogo className="mx-auto mb-6 h-12 w-12 drop-shadow-lg" />
        <h1 className="text-xl font-semibold">{t("Thanks, {0}!", [first])}</h1>
        <p className="mt-2 text-ink-600">{t("An admin will look at your request to join. Once they approve it, sign in with the email and password you just chose.")}</p>
        <Link className="btn-secondary mt-6" to="/">{t("Back to the public page")}</Link>
        {getYourOwn && <WhileYouWait />}
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError(t("Use at least 8 characters."));
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ pending?: boolean }>("/api/auth/join", {
        email, password, first_name: first, last_name: last, ...(asking && note.trim() && { note }), website,
      });
      if (res.pending) return setWaiting(true);
      await refresh();
      navigate("/app", { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-gradient-to-b from-primary-50 to-ink-50 px-4 py-16 sm:py-24">
      <div className="mx-auto max-w-sm">
        <SiteLogo className="mx-auto mb-6 h-12 w-12 drop-shadow-lg" />
        <form onSubmit={submit} className="card space-y-4 p-7 shadow-xl">
          <div>
            <h1 className="text-xl font-semibold">{asking ? t("Ask to join {0}", [settings.site_name]) : t("Join {0}", [settings.site_name])}</h1>
            <p className="mt-1 text-sm text-ink-500">
              {asking ? t("An admin approves each new member before they can sign in.") : t("Make an account and you're in.")}
            </p>
          </div>
          <input className="input" type="email" required placeholder={t("Email")} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <input className="input" required maxLength={100} placeholder={t("First name")} autoComplete="given-name" value={first} onChange={(e) => setFirst(e.target.value)} />
            <input className="input" required maxLength={100} placeholder={t("Last name")} autoComplete="family-name" value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
          <input className="input" type="password" required minLength={8} placeholder={t("Password (8+ characters)")} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          {asking && (
            <textarea className="input min-h-20" maxLength={500} placeholder={t("A note for the admins (optional): who you are, how you know us")} value={note} onChange={(e) => setNote(e.target.value)} />
          )}
          {/* Not for people: programs that fill in every field are quietly ignored. */}
          <input className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} />
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <button className="btn-primary w-full" disabled={busy}>{asking ? t("Send request") : t("Join")}</button>
        </form>
        <p className="mt-4 text-center text-sm text-ink-500">
          {t("Already a member?")} <Link to="/login" className="font-medium text-primary-700 hover:underline">{t("Sign in")}</Link>
        </p>
        {getYourOwn && <WhatIsNorthernLights />}
      </div>
    </div>
  );
}
