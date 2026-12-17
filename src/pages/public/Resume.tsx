import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate } from "react-router-dom";
import { ArrowLeft, Download } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../auth/AuthProvider";
import { useSite } from "../../lib/site";
import { safeHref, type ProfessionalPage, type ProfileSection, type Section } from "../../lib/home";
import { t } from "../../lib/i18n";

// A plain résumé made from the professional page, for printing or saving as a
// PDF. It is always black on white, whatever the site's theme, and its own
// page so nothing of the site's header or footer ends up on paper.

const hostOf = (href: string) => {
  try {
    const u = new URL(href);
    return (u.host + u.pathname).replace(/^www\./, "").replace(/\/$/, "");
  } catch {
    return href;
  }
};

export default function Resume() {
  const { settings } = useSite();
  const { user, loading } = useAuth();
  const isAdmin = Boolean(user?.is_admin);
  // Admins can look at it while the page is still hidden from visitors.
  const [hidden, setHidden] = useState<ProfessionalPage | null | undefined>(undefined);
  useEffect(() => {
    if (isAdmin) void api.get<ProfessionalPage | null>("/api/admin/professional").then(setHidden).catch(() => setHidden(null));
  }, [isAdmin]);

  const page = isAdmin ? hidden : settings?.professional;
  const sections = (page?.sections ?? []).filter((s) => !s.hidden);
  const profile = sections.find((s): s is ProfileSection => s.type === "profile");
  const name = profile?.name || settings?.site_name || "";

  useEffect(() => {
    if (!name) return;
    // Browsers name the saved PDF after the page title.
    const before = document.title;
    document.title = t("{0} – Résumé", [name]);
    return () => {
      document.title = before;
    };
  }, [name]);

  if (loading || !settings || (isAdmin && hidden === undefined)) return null;
  if (!page) return <Navigate to="/" replace />;

  const contact = sections.find((s) => s.type === "contact");
  const online = `${window.location.origin}/professional`;
  const details: ReactNode[] = [
    profile?.location,
    contact?.type === "contact" && contact.email && <a href={`mailto:${contact.email}`}>{contact.email}</a>,
    contact?.type === "contact" && contact.phone,
    <a href={online}>{hostOf(online)}</a>,
    ...(contact?.type === "contact" ? contact.items.filter((it) => it.href).map((it) => <a href={safeHref(it.href)}>{hostOf(it.href)}</a>) : []),
  ].filter(Boolean);

  return (
    <div className="min-h-screen bg-neutral-100 text-neutral-900 [color-scheme:light] print:bg-white">
      <div className="sticky top-0 z-10 border-b border-neutral-200 bg-white/90 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-[52rem] flex-wrap items-center gap-3 px-4 py-3">
          <Link to="/professional" className="mr-auto inline-flex items-center gap-1 text-sm text-neutral-600 hover:text-neutral-900">
            <ArrowLeft size={14} /> {t("Back to the page")}
          </Link>
          <span className="hidden text-xs text-neutral-500 sm:inline">{t("Choose \"Save as PDF\" in the print window.")}</span>
          <button className="btn-primary" onClick={() => window.print()}><Download size={16} /> {t("Download PDF")}</button>
        </div>
      </div>

      <article className="mx-auto my-8 max-w-[52rem] bg-white px-8 py-10 shadow-sm sm:px-14 sm:py-14 print:my-0 print:max-w-none print:p-0 print:shadow-none">
        <header className="border-b-2 border-neutral-900 pb-5">
          <h1 className="text-4xl font-semibold tracking-tight">{name}</h1>
          {profile?.headline && <p className="mt-1 text-lg text-neutral-700">{profile.headline}</p>}
          <p className="mt-3 flex flex-wrap gap-x-2 text-sm text-neutral-600">
            {details.map((d, i) => <span key={i}>{i > 0 && <span className="mr-2 text-neutral-300">|</span>}{d}</span>)}
          </p>
        </header>
        {sections.map((s) => <Part key={s.id} s={s} />)}
      </article>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h2 className="mt-7 mb-3 border-b border-neutral-300 pb-1 text-sm font-semibold tracking-widest text-neutral-800 uppercase">{children}</h2>;
}

/** One section of the page, the way it reads on paper. Sections with no place on a résumé are left out. */
function Part({ s }: { s: Section }) {
  switch (s.type) {
    case "text":
    case "split":
      if (!s.body) return null;
      return (
        <section>
          {s.heading && <Heading>{s.heading}</Heading>}
          <p className="text-[0.95rem] leading-relaxed whitespace-pre-line">{s.body}</p>
        </section>
      );
    case "stats": {
      const items = s.items.filter((it) => it.value);
      if (!items.length) return null;
      return (
        <section className="mt-6 flex flex-wrap gap-x-8 gap-y-2 break-inside-avoid">
          {items.map((it, i) => (
            <p key={i} className="text-sm"><strong className="text-lg">{it.value}</strong> <span className="text-neutral-600">{it.label}</span></p>
          ))}
        </section>
      );
    }
    case "timeline":
      if (!s.items.length) return null;
      return (
        <section>
          <Heading>{s.heading}</Heading>
          <div className="space-y-4">
            {s.items.map((it, i) => (
              <div key={i} className="break-inside-avoid">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <h3 className="font-semibold">{it.title}{it.org && <span className="font-normal text-neutral-700">{it.title ? ", " : ""}{it.org}</span>}</h3>
                  {it.dates && <span className="text-sm whitespace-nowrap text-neutral-600">{it.dates}</span>}
                </div>
                {it.place && <p className="text-sm text-neutral-500">{it.place}</p>}
                {it.body && <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-neutral-800">{it.body}</p>}
              </div>
            ))}
          </div>
        </section>
      );
    case "featured": {
      const items = s.items.filter((it) => it.title);
      if (!items.length) return null;
      return (
        <section>
          <Heading>{s.heading}</Heading>
          <ul className="space-y-2">
            {items.map((it, i) => (
              <li key={i} className="text-sm break-inside-avoid">
                <strong>{it.title}</strong>
                {it.href && <a className="ml-2 text-neutral-500" href={safeHref(it.href)}>{hostOf(it.href)}</a>}
                {it.body && <span className="block text-neutral-700">{it.body}</span>}
              </li>
            ))}
          </ul>
        </section>
      );
    }
    case "skills":
      if (!s.items.length) return null;
      return (
        <section className="break-inside-avoid">
          <Heading>{s.heading}</Heading>
          <p className="text-sm leading-relaxed">{s.items.map((it) => it.title).filter(Boolean).join(" · ")}</p>
        </section>
      );
    default:
      return null;
  }
}
