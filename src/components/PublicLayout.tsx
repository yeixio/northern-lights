import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { ArrowRight, Briefcase, Smile } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { useSite } from "../lib/site";
import SiteLogo from "./SiteLogo";
import { getYourOwnUrl } from "./GetYourOwn";
import { t } from "../lib/i18n";

const navLink = ({ isActive }: { isActive: boolean }) =>
  `rounded-lg px-3 py-2 text-sm font-medium transition ${isActive ? "text-ink-900" : "text-ink-500 hover:text-ink-900"}`;

/**
 * Personal or professional: shown on the front page once a site has a public
 * professional page, so visitors pick which side of the owner they came for.
 */
function PageSwitch({ className = "" }: { className?: string }) {
  const { settings } = useSite();
  const { pathname } = useLocation();
  const landing = settings?.professional?.landing ?? "personal";
  const onPro = pathname === "/professional";
  if (!["/", "/personal", "/professional"].includes(pathname) || (!settings?.professional && !onPro)) return null;
  const active = onPro || (pathname === "/" && landing === "professional") ? "professional" : "personal";
  const options = [
    { kind: "personal", label: t("Personal"), icon: Smile, to: landing === "personal" ? "/" : "/personal" },
    { kind: "professional", label: t("Professional"), icon: Briefcase, to: landing === "professional" ? "/" : "/professional" },
  ] as const;
  return (
    <div role="tablist" aria-label={t("Which page")} className={`inline-flex rounded-full border border-ink-200 bg-ink-100/70 p-1 text-sm ${className}`}>
      {options.map(({ kind, label, icon: Icon, to }) => (
        <Link
          key={kind}
          to={to}
          role="tab"
          aria-selected={active === kind}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 font-medium transition ${
            active === kind ? "bg-surface text-ink-900 shadow-sm" : "text-ink-500 hover:text-ink-900"
          }`}
        >
          <Icon size={14} /> {label}
        </Link>
      ))}
    </div>
  );
}

export default function PublicLayout() {
  const { user } = useAuth();
  const { settings } = useSite();
  const name = settings?.site_name ?? "Northern Lights";
  const mode = settings?.signup_mode ?? "invite";
  const joinLabel = mode === "request" ? t("Ask to join") : t("Join");
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-50 border-b border-ink-200/70 bg-surface/80 backdrop-blur-xl">
        <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/" className="flex min-w-0 items-center gap-2.5 font-semibold tracking-tight">
            <SiteLogo />
            <span className="truncate">{name}</span>
          </Link>
          <PageSwitch className="max-md:hidden" />
          <div className="flex items-center gap-1">
            <NavLink to="/" end className={(a) => `${navLink(a)} max-sm:hidden`}>{t("Home")}</NavLink>
            <NavLink to="/gallery" className={navLink}>{t("Gallery")}</NavLink>
            {user ? (
              <Link to="/app" className="btn-primary ml-2 py-1.5">{t("Members")} <ArrowRight size={14} /></Link>
            ) : (
              <>
                <Link to="/login" className={mode === "invite" ? "btn-secondary ml-2 py-1.5" : "btn-ghost ml-1 py-1.5"}>{t("Sign in")}</Link>
                {mode !== "invite" && <Link to="/join" className="btn-primary ml-1 py-1.5">{joinLabel}</Link>}
              </>
            )}
          </div>
        </nav>
      </header>
      <main className="flex-1">
        <div className="flex justify-center empty:hidden md:hidden">
          <PageSwitch className="my-3" />
        </div>
        <Outlet />
      </main>
      <footer className="border-t border-ink-200 bg-surface">
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-4 px-4 py-10 text-sm text-ink-500 sm:flex-row sm:justify-between sm:px-6">
          <div className="flex flex-col items-center gap-1 sm:items-start">
            <div className="flex items-center gap-2.5">
              <SiteLogo className="h-6 w-6" />
              <span>© {new Date().getFullYear()} {name}</span>
            </div>
            {settings?.footer_text && <p className="max-w-md text-center text-xs text-ink-400 sm:text-left">{settings.footer_text}</p>}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
            {settings?.contact_form
              ? <Link className="hover:text-ink-900" to="/contact">{t("Contact")}</Link>
              : settings?.contact_email && <a className="hover:text-ink-900" href={`mailto:${settings.contact_email}`}>{settings.contact_email}</a>}
            <Link className="hover:text-ink-900" to="/gallery">{t("Gallery")}</Link>
            <Link className="hover:text-ink-900" to={user ? "/app" : "/login"}>{t("Members")}</Link>
            {!user && mode !== "invite" && <Link className="hover:text-ink-900" to="/join">{joinLabel}</Link>}
            {settings?.show_credit !== false && (
              <a className="text-ink-400 hover:text-ink-900" href={getYourOwnUrl("footer")} target="_blank" rel="noopener">{t("Powered by Northern Lights")}</a>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
