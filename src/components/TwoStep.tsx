import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { api, errorText } from "../lib/api";

/**
 * Turns two-step sign-in on (scan a QR code with an authenticator app, type
 * its code, keep the recovery codes) and off again.
 */
export default function TwoStep({ on, onChange }: { on: boolean; onChange: () => Promise<void> | void }) {
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (on) api.get<{ recovery_codes_left: number }>("/api/me/two-step").then((s) => setLeft(s.recovery_codes_left)).catch(() => {});
  }, [on]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (recovery) {
    return (
      <div className="space-y-3">
        <p className="text-sm font-medium text-primary-700">Two-step sign-in is on.</p>
        <p className="text-sm text-ink-600">
          Keep these recovery codes somewhere safe, like a password manager or a printed page. Each one signs you in once if you lose your phone. They are not shown again.
        </p>
        <pre className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg bg-ink-100 p-4 font-mono text-sm">{recovery.map((c) => <span key={c}>{c}</span>)}</pre>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => void navigator.clipboard.writeText(recovery.join("\n")).catch(() => {})}>Copy</button>
          <button className="btn-primary" onClick={() => setRecovery(null)}>I saved them</button>
        </div>
      </div>
    );
  }

  if (on) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-ink-600">
          On. Signing in asks for your password and a code from your authenticator app.
          {left !== null && ` You have ${left} recovery ${left === 1 ? "code" : "codes"} left.`}
        </p>
        {asking ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api.post("/api/me/two-step/off", { password });
                setPassword("");
                setAsking(false);
                await onChange();
              });
            }}
          >
            <input className="input" type="password" required autoFocus autoComplete="current-password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
            {error && <p className="text-sm text-rose-600">{error}</p>}
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => setAsking(false)}>Cancel</button>
              <button className="btn-danger" disabled={busy}>Turn off</button>
            </div>
          </form>
        ) : (
          <button className="btn-secondary" onClick={() => setAsking(true)}>Turn off two-step sign-in</button>
        )}
      </div>
    );
  }

  if (setup) {
    return (
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const done = await api.post<{ recovery_codes: string[] }>("/api/me/two-step/confirm", { code });
            setSetup(null);
            setCode("");
            setRecovery(done.recovery_codes);
            await onChange();
          });
        }}
      >
        <p className="text-sm text-ink-600">
          1. Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password and others all work) and scan this code.
        </p>
        <div className="mx-auto w-48 rounded-xl bg-white p-2" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: renderSVG(setup.uri) }} />
        <p className="text-center text-xs text-ink-500">Can't scan? Type this key into the app: <span className="font-mono break-all select-all">{setup.secret}</span></p>
        <p className="text-sm text-ink-600">2. Type the 6-digit code the app shows.</p>
        <input className="input" inputMode="numeric" autoComplete="one-time-code" required autoFocus placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} />
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="flex gap-2">
          <button type="button" className="btn-secondary" onClick={() => setSetup(null)}>Cancel</button>
          <button className="btn-primary" disabled={busy}>Turn on</button>
        </div>
      </form>
    );
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setSetup(await api.post<{ secret: string; uri: string }>("/api/me/two-step/start", { password }));
          setPassword("");
        });
      }}
    >
      <p className="text-sm text-ink-600">
        Ask for a code from an app on your phone as well as your password, so a stolen password alone can't get into your account. A good idea for admins.
      </p>
      <input className="input" type="password" required autoComplete="current-password" placeholder="Your password, to start" value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <button className="btn-primary" disabled={busy}>Set up two-step sign-in</button>
    </form>
  );
}
