import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { QrCode } from "lucide-react";
import Spinner from "../../components/Spinner";
import { SiteLogo } from "../SiteBadge";
import { acceptInvite, fetchInfo, inviteFor, login, pair, siteAddress, type Site, type SiteInfo } from "../sites";
import { t } from "../../lib/i18n";
import { rich } from "../../lib/rich";

type Step =
  | { kind: "address" }
  | { kind: "pairing"; address: string }
  | { kind: "login"; info: SiteInfo }
  | { kind: "invite"; info: SiteInfo; token: string; email: string | null; message: string | null; shared?: boolean; needs_approval?: boolean }
  | { kind: "waiting"; info: SiteInfo };

/** An invite link from a site, e.g. https://family.example.org/welcome?token=…. */
function parseInvite(text: string) {
  try {
    const url = new URL(text.trim());
    const token = url.searchParams.get("token");
    return url.pathname === "/welcome" && token ? { address: url.origin, token } : null;
  } catch {
    return null;
  }
}

const preview = (info: SiteInfo) => ({ url: info.url, info } as Site);

/**
 * Adding a site, three ways: the QR code from a site's "Get the app" page
 * (opened as /add#instance=…&code=…), an invite link, or an address plus
 * email and password.
 */
export default function AddSite() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState<Step>({ kind: "address" });
  const [input, setInput] = useState(params.get("site") ?? "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Asked for once the site says this member uses two-step sign-in.
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handled = useRef(false);

  const done = (site: Site) => navigate(`/?site=${encodeURIComponent(site.url)}`, { replace: true });

  async function attempt(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      if ((err as { twoStep?: boolean }).twoStep) setNeedCode(true);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // A scanned QR code: sign in straight away, then drop the code from the address bar.
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const instance = hash.get("instance");
    const code = hash.get("code");
    const invite = hash.get("invite");
    history.replaceState(null, "", window.location.pathname + window.location.search);
    if (instance && code) {
      const address = siteAddress(instance);
      setStep({ kind: "pairing", address });
      void attempt(async () => done(await pair(address, code)));
    } else if (invite) {
      setInput(invite);
      void next(invite);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function next(text = input) {
    return attempt(async () => {
      const inv = parseInvite(text);
      if (inv) {
        const [info, details] = await Promise.all([fetchInfo(inv.address), inviteFor(inv.address, inv.token)]);
        setStep({ kind: "invite", info, token: inv.token, ...details });
        return;
      }
      let address: string;
      try {
        address = siteAddress(text);
      } catch {
        throw new Error(t("Enter a site address like family.example.org"));
      }
      setStep({ kind: "login", info: await fetchInfo(address) });
    });
  }

  if (step.kind === "pairing") {
    return (
      <div className="mx-auto max-w-md space-y-4 py-12 text-center">
        {busy ? <Spinner full /> : error && (
          <>
            <p className="text-rose-600">{error}</p>
            <button className="btn-secondary" onClick={() => (setError(null), setStep({ kind: "address" }))}>{t("Add the site another way")}</button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("Add a site")}</h1>
        <p className="text-ink-600">{t("See every Northern Lights site you belong to in one place.")}</p>
      </div>

      {step.kind === "address" && (
        <>
          <div className="card flex gap-3 p-4 text-sm text-ink-600">
            <QrCode className="shrink-0 text-primary-700" size={28} />
            <p>
              {rich("<0>Fastest:</0> on the site, open the menu and choose <1>Get the app</1>, then point your phone's camera at the code. You'll be signed in without typing anything.", [(text) => <strong className="text-ink-900">{text}</strong>, (text) => <strong>{text}</strong>])}
            </p>
          </div>
          <form className="card space-y-3 p-4" onSubmit={(e) => (e.preventDefault(), void next())}>
            <label className="block space-y-2">
              <span className="text-sm font-medium">{t("Site address or invite link")}</span>
              <input className="input" autoFocus placeholder={t("family.example.org")} value={input} onChange={(e) => setInput(e.target.value)} />
            </label>
            {error && <p className="text-sm text-rose-600">{error}</p>}
            <button className="btn-primary w-full" disabled={busy || !input.trim()}>{busy ? t("Checking…") : t("Continue")}</button>
          </form>
        </>
      )}

      {step.kind === "login" && (
        <form
          className="card space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(async () => done(await login(step.info.url, email, password, needCode ? code : undefined)));
          }}
        >
          <div className="flex items-center gap-3">
            <SiteLogo site={preview(step.info)} className="h-10 w-10" />
            <div className="min-w-0">
              <div className="truncate font-semibold">{step.info.name}</div>
              <div className="truncate text-sm text-ink-500">{new URL(step.info.url).host}</div>
            </div>
          </div>
          <input className="input" type="email" autoComplete="email" required placeholder={t("Email")} value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" autoComplete="current-password" required placeholder={t("Password")} value={password} onChange={(e) => setPassword(e.target.value)} />
          {needCode && (
            <input className="input" inputMode="numeric" autoComplete="one-time-code" required autoFocus placeholder={t("6-digit code, or a recovery code")} value={code} onChange={(e) => setCode(e.target.value)} />
          )}
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? t("Signing in…") : t("Sign in to {0}", [step.info.name])}</button>
          <button type="button" className="btn-ghost w-full" onClick={() => setStep({ kind: "address" })}>{t("Back")}</button>
        </form>
      )}

      {step.kind === "invite" && (
        <form
          className="card space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(async () => {
              const site = await acceptInvite(step.info.url, { token: step.token, password, first_name: first, last_name: last, ...(step.shared && { email }) });
              if (site) done(site);
              else setStep({ kind: "waiting", info: step.info });
            });
          }}
        >
          <div className="flex items-center gap-3">
            <SiteLogo site={preview(step.info)} className="h-10 w-10" />
            <div className="min-w-0">
              <div className="truncate font-semibold">{t("Join {0}", [step.info.name])}</div>
              {step.email && <div className="truncate text-sm text-ink-500">{t("as {0}", [step.email])}</div>}
            </div>
          </div>
          {step.message && <p className="rounded-lg bg-ink-100 px-3 py-2 text-sm italic">"{step.message}"</p>}
          {step.needs_approval && <p className="text-sm text-ink-500">{t("An admin approves each new member before they can sign in.")}</p>}
          {step.shared && <input className="input" type="email" autoComplete="email" required placeholder={t("Your email")} value={email} onChange={(e) => setEmail(e.target.value)} />}
          <div className="flex gap-2">
            <input className="input" required placeholder={t("First name")} value={first} onChange={(e) => setFirst(e.target.value)} />
            <input className="input" required placeholder={t("Last name")} value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
          <input className="input" type="password" autoComplete="new-password" required minLength={8} placeholder={t("Choose a password (8+ characters)")} value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? t("Joining…") : t("Join {0}", [step.info.name])}</button>
          <button type="button" className="btn-ghost w-full" onClick={() => setStep({ kind: "address" })}>{t("Back")}</button>
        </form>
      )}

      {step.kind === "waiting" && (
        <div className="card space-y-3 p-4 text-center">
          <SiteLogo site={preview(step.info)} className="mx-auto h-10 w-10" />
          <p className="font-semibold">{t("Thanks, {0}!", [first])}</p>
          <p className="text-sm text-ink-600">{t("An admin of {0} will look at your request. Once they approve it, add the site here with the email and password you just chose.", [step.info.name])}</p>
          <button className="btn-secondary w-full" onClick={() => navigate("/")}>{t("Done")}</button>
        </div>
      )}
    </div>
  );
}
