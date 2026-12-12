import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { api, ApiError, errorText } from "../../lib/api";
import { useAuth } from "../../auth/AuthProvider";
import SiteLogo from "../../components/SiteLogo";
import { t } from "../../lib/i18n";
import { useSite } from "../../lib/site";

export default function Login() {
  const { user, needsSetup, mailEnabled, refresh } = useAuth();
  const signupMode = useSite().settings?.signup_mode ?? "invite";
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? "/app";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Asked for once the site says this member uses two-step sign-in.
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");
  const [mode, setMode] = useState<"password" | "reset">("password");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (needsSetup) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to={from} replace />;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "password") {
        await api.post("/api/auth/login", { email, password, ...(needCode && { code }) });
        await refresh();
        navigate(from, { replace: true });
      } else {
        await api.post("/api/auth/password/forgot", { email });
        setNotice(t("If that email belongs to a member, a reset link is on its way."));
      }
    } catch (err) {
      // The first time, this is the site asking for the code, not a mistake.
      if (err instanceof ApiError && err.twoStep && !needCode) setNeedCode(true);
      else setError(errorText(err));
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
          <h1 className="text-xl font-semibold">{mode === "password" ? t("Member login") : t("Reset password")}</h1>
          <p className="mt-1 text-sm text-ink-500">
            {mode === "password"
              ? signupMode === "invite"
                ? t("This network is invite-only. Ask a member to invite you.")
                : <>{t("Not a member yet?")} <Link to="/join" className="font-medium text-primary-700 hover:underline">{signupMode === "request" ? t("Ask to join") : t("Join")}</Link></>
              : mailEnabled
                ? t("We'll email you a link to choose a new password.")
                : t("Email isn't set up on this site. Ask an admin to send you a reset link.")}
          </p>
        </div>
        {(mode === "password" || mailEnabled) && (
          <input className="input" type="email" required placeholder={t("Email")} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        )}
        {mode === "password" && (
          <input className="input" type="password" required placeholder={t("Password")} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        )}
        {mode === "password" && needCode && (
          <div>
            <input className="input" inputMode="numeric" autoComplete="one-time-code" required autoFocus placeholder={t("6-digit code")} value={code} onChange={(e) => setCode(e.target.value)} />
            <p className="mt-1 text-xs text-ink-500">{t("From your authenticator app. Lost your phone? Type one of your recovery codes instead.")}</p>
          </div>
        )}
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {notice && <p className="text-sm text-primary-700">{notice}</p>}
        {(mode === "password" || mailEnabled) && (
          <button className="btn-primary w-full" disabled={busy}>
            {mode === "password" ? t("Sign in") : t("Send reset link")}
          </button>
        )}
        <button type="button" className="w-full text-sm text-ink-500 hover:underline" onClick={() => setMode(mode === "password" ? "reset" : "password")}>
          {mode === "password" ? t("Forgot your password?") : t("Back to sign in")}
        </button>
      </form>
      <p className="mt-4 text-center text-sm"><Link to="/" className="text-ink-500 hover:underline">{t("Back to the public page")}</Link></p>
      </div>
    </div>
  );
}
