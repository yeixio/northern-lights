import { useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../../lib/api";
import { useSite } from "../../lib/site";
import { t } from "../../lib/i18n";
import { rich } from "../../lib/rich";

/** A form that emails the site's contact address, so visitors don't need a mail app. */
export default function Contact() {
  const { settings } = useSite();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (settings && !settings.contact_form) {
    return (
      <p className="p-12 text-center text-ink-500">
        {settings.contact_email
          ? rich("Write to <0/>.", [() => <a className="underline" href={`mailto:${settings.contact_email}`}>{settings.contact_email}</a>])
          : <>{t("This site has no contact address.")} <Link className="underline" to="/">{t("Back to the home page")}</Link>.</>}
      </p>
    );
  }
  if (sent) {
    return (
      <div className="mx-auto max-w-md px-4 py-24 text-center">
        <h1 className="text-xl font-semibold">{t("Thanks, your message is on its way")}</h1>
        <p className="mt-2 text-ink-600">{t("Any answer will come to {0}.", [email])}</p>
        <Link className="btn-secondary mt-6" to="/">{t("Back to the home page")}</Link>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/public/contact", { name, email, message, website });
      setSent(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <form onSubmit={submit} className="card space-y-4 p-7">
        <div>
          <h1 className="text-xl font-semibold">{t("Get in touch")}</h1>
          <p className="mt-1 text-sm text-ink-500">{t("Your message goes to the people who run {0}.", [settings?.site_name ?? t("this site")])}</p>
        </div>
        <input className="input" required maxLength={100} placeholder={t("Your name")} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input" type="email" required placeholder={t("Your email, for the answer")} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <textarea className="input min-h-36" required maxLength={5000} placeholder={t("Your message")} value={message} onChange={(e) => setMessage(e.target.value)} />
        {/* Not for people: programs that fill in every field are quietly ignored. */}
        <input className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} />
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{t("Send")}</button>
      </form>
    </div>
  );
}
