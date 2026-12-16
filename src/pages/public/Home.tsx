import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { EyeOff, FileUp, Images, LayoutTemplate, Palette, PenLine, Plus, RotateCcw, Settings2, Sparkles, UserPlus, X } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { useAuth } from "../../auth/AuthProvider";
import { useSite } from "../../lib/site";
import {
  newId, newSection, SECTION_INFO, starterProfessional, starterSections,
  type PageKind, type ProfessionalPage, type Section, type SectionType,
} from "../../lib/home";
import type { SiteTheme } from "../../lib/theme";
import type { Album, PublicPost } from "../../lib/types";
import { EditingContext } from "../../components/home/editable";
import { HomeDataContext, SectionView } from "../../components/home/sections";
import { AddSectionDialog, InsertPoint, SectionFrame, SectionSettings } from "../../components/home/editor";
import ThemePanel from "../../components/ThemePanel";
import { Drawer, Field, Segmented, Toggle } from "../../components/ui";
import LinkedInImport from "../../components/home/LinkedInImport";
import { t } from "../../lib/i18n";

type Panel = { kind: "theme" } | { kind: "page" } | { kind: "linkedin" } | { kind: "section"; id: string } | null;
type PageMeta = Pick<ProfessionalPage, "enabled" | "landing">;

/** The site's front page: the personal home page, or the professional page when an admin chose to open on it. */
export default function Home() {
  const { settings } = useSite();
  const kind = settings?.professional?.landing === "professional" ? "professional" : "personal";
  return <SectionPage key={kind} kind={kind} />;
}

/**
 * One of the two public pages, edited in place by admins. The personal page is
 * the site's home page; the professional one is like a résumé or LinkedIn
 * profile, and visitors only see it once an admin turns it on.
 */
export function SectionPage({ kind }: { kind: PageKind }) {
  const { settings, theme, reload, previewTheme } = useSite();
  const { user, loading: authLoading, needsSetup, setupNeedsLink } = useAuth();
  const [params, setParams] = useSearchParams();
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [posts, setPosts] = useState<PublicPost[] | null>(null);
  const pro = kind === "professional";
  const isAdmin = Boolean(user?.is_admin);
  // Admins get the professional page also while it is hidden from visitors.
  const [adminPro, setAdminPro] = useState<ProfessionalPage | null | undefined>(undefined);
  const [meta, setMeta] = useState<PageMeta | null>(null);

  // While editing, `draft` holds the unsaved sections (and maybe theme).
  const [draft, setDraft] = useState<Section[] | null>(null);
  const [themeDraft, setThemeDraft] = useState<SiteTheme | null>(null);
  const [dirty, setDirty] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // The starter professional page is about the admin making it.
  const ownName = user && (user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" "));
  const editing = draft !== null;
  const proPage = isAdmin ? adminPro : settings?.professional;
  const savedMeta: PageMeta = { enabled: proPage?.enabled ?? false, landing: proPage?.landing ?? "personal" };
  const saved = useMemo(
    () => pro ? proPage?.sections ?? starterProfessional(settings, ownName) : settings?.home?.sections ?? starterSections(settings),
    [pro, proPage, settings, ownName],
  );
  const sections = draft ?? saved.filter((s) => !s.hidden);
  const loading = pro && (authLoading || (isAdmin && adminPro === undefined));

  useEffect(() => {
    api.get<Album[]>("/api/public/albums").then(setAlbums).catch(() => setAlbums([]));
    api.get<PublicPost[]>("/api/public/posts").then(setPosts).catch(() => setPosts([]));
  }, []);

  const loadAdminPro = useCallback(async () => {
    setAdminPro(await api.get<ProfessionalPage | null>("/api/admin/professional").catch(() => null));
  }, []);
  useEffect(() => {
    if (pro && isAdmin) void loadAdminPro();
  }, [pro, isAdmin, loadAdminPro]);

  const startEditing = useCallback((open: Panel = null) => {
    setDraft(structuredClone(saved));
    setMeta(savedMeta);
    setThemeDraft(null);
    setDirty(false);
    setError(null);
    setPanel(open);
  }, [saved, savedMeta.enabled, savedMeta.landing]);

  // ?edit or ?edit=theme (linked from the admin page) opens the editor.
  const handledEdit = useRef(false);
  useEffect(() => {
    const edit = params.get("edit");
    if (edit === null || !isAdmin || !settings || loading || handledEdit.current) return;
    handledEdit.current = true;
    startEditing(edit === "theme" ? { kind: "theme" } : pro && !proPage ? { kind: "page" } : null);
    setParams({}, { replace: true });
  }, [params, isAdmin, settings, loading, pro, proPage, startEditing, setParams]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const change = (fn: (all: Section[]) => Section[]) => {
    setDraft((all) => (all ? fn(all) : all));
    setDirty(true);
  };
  const update = (id: string, patch: Partial<Section>) => change((all) => all.map((s) => (s.id === id ? ({ ...s, ...patch } as Section) : s)));
  const move = (from: number, to: number) => change((all) => {
    const next = [...all];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  });

  function setTheme(t: SiteTheme) {
    setThemeDraft(t);
    previewTheme(t);
    setDirty(true);
  }

  function setPageMeta(patch: Partial<PageMeta>) {
    setMeta((m) => (m ? { ...m, ...patch } : m));
    setDirty(true);
  }

  function stopEditing() {
    if (dirty && !confirm(t("Discard your changes?"))) return;
    setMeta(null);
    setDraft(null);
    setThemeDraft(null);
    previewTheme(null);
    setPanel(null);
    setDirty(false);
  }

  async function save() {
    // Let a text field that still has focus commit its value first.
    (document.activeElement as HTMLElement | null)?.blur();
    await new Promise((r) => setTimeout(r));
    setSaving(true);
    setError(null);
    try {
      if (pro) await api.put("/api/admin/professional", { ...meta, sections: draftRef.current });
      else await api.put("/api/admin/home", { sections: draftRef.current });
      if (themeDraft) await api.put("/api/admin/theme", themeDraft);
      await reload();
      if (pro) await loadAdminPro();
      setMeta(null);
      previewTheme(null);
      setDraft(null);
      setThemeDraft(null);
      setPanel(null);
      setDirty(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const panelSection = panel?.kind === "section" ? draft?.find((s) => s.id === panel.id) : undefined;

  if (loading) return null;
  // Visitors only get the professional page once an admin turns it on.
  if (pro && !isAdmin && !settings?.professional) return settings ? <Navigate to="/" replace /> : null;

  return (
    <EditingContext.Provider value={editing}>
      <HomeDataContext.Provider value={{ albums, posts }}>
        {needsSetup && !setupNeedsLink && <SetupBanner />}
        {!pro && isAdmin && !editing && !settings?.home && <GettingStarted onEdit={(theme) => startEditing(theme ? { kind: "theme" } : null)} />}
        {pro && isAdmin && !editing && !savedMeta.enabled && (
          <div className="border-b border-amber-200 bg-amber-50 text-amber-900">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3 text-sm sm:px-6">
              <EyeOff size={18} />
              <p className="mr-auto">
                <strong>{proPage ? t("Only admins can see this page.") : t("This is a starter professional page.")}</strong>{" "}
                {t("Fill it in, then turn on \"Show to visitors\" in Page settings.")}
              </p>
              {!proPage && <button className="btn-secondary py-1.5" onClick={() => startEditing({ kind: "linkedin" })}><FileUp size={16} /> {t("Import from LinkedIn")}</button>}
              <button className="btn-primary py-1.5" onClick={() => startEditing({ kind: "page" })}>{t("Edit page")}</button>
            </div>
          </div>
        )}

        {editing && (
          <div className="sticky top-16 z-40 border-b border-ink-200 bg-surface/90 backdrop-blur-xl">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2.5 sm:px-6">
              <div className="mr-auto flex items-center gap-2 text-sm">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary-500 opacity-60" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary-600" />
                </span>
                <span className="font-medium">{pro ? t("Editing professional page") : t("Editing home page")}</span>
                {pro && meta && !meta.enabled && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">{t("Hidden from visitors")}</span>}
                {!pro && <span className="hidden text-ink-500 sm:inline">{t("· click any text to change it")}</span>}
              </div>
              <button className="btn-ghost" onClick={() => setAdding(draft!.length)}><Plus size={16} /> {t("Section")}</button>
              {pro && <button className="btn-ghost" onClick={() => setPanel({ kind: "page" })}><Settings2 size={16} /> {t("Page settings")}</button>}
              <button className="btn-ghost" onClick={() => setPanel({ kind: "theme" })}><Palette size={16} /> {t("Theme")}</button>
              <button
                className="btn-ghost"
                title={t("Start over from the starter layout")}
                onClick={() => confirm(t("Replace this page with the starter layout?")) && change(() => pro ? starterProfessional(settings, ownName) : starterSections(settings))}
              >
                <RotateCcw size={16} /> <span className={pro ? "hidden xl:inline" : "hidden sm:inline"}>{t("Starter layout")}</span>
              </button>
              <button className="btn-secondary" onClick={stopEditing}>{t("Cancel")}</button>
              <button className="btn-primary" onClick={save} disabled={saving}>{saving ? t("Saving…") : dirty ? t("Save changes") : t("Done")}</button>
            </div>
            {error && <p className="mx-auto max-w-6xl px-6 pb-2 text-sm text-rose-600">{error}</p>}
          </div>
        )}

        {sections.map((s, i) => editing ? (
          <div key={s.id} id={`section-${s.id}`} className="scroll-mt-32">
            {i > 0 && <InsertPoint onClick={() => setAdding(i)} />}
            <SectionFrame
              s={s}
              index={i}
              count={sections.length}
              onMove={(to) => move(i, to)}
              onSettings={() => setPanel({ kind: "section", id: s.id })}
              onDuplicate={() => change((all) => [...all.slice(0, i + 1), { ...structuredClone(s), id: newId() }, ...all.slice(i + 1)])}
              onToggle={() => update(s.id, { hidden: !s.hidden })}
              onDelete={() => confirm(t("Delete this {0} section?", [SECTION_INFO[s.type].name.toLowerCase()])) && change((all) => all.filter((x) => x.id !== s.id))}
            >
              <SectionView s={s} set={(patch) => update(s.id, patch)} />
            </SectionFrame>
          </div>
        ) : (
          <SectionView key={s.id} s={s} set={() => undefined} />
        ))}

        {editing && <InsertPoint always onClick={() => setAdding(sections.length)} />}
        {!pro && !editing && !user && settings?.signup_mode && settings.signup_mode !== "invite" && <JoinBand mode={settings.signup_mode} name={settings.site_name} />}
        {!editing && sections.length === 0 && (
          <div className="px-4 py-32 text-center text-ink-500">{t("Nothing here yet.")}</div>
        )}

        {isAdmin && !editing && (
          <button onClick={() => startEditing()} className="btn-primary fixed right-5 bottom-5 z-40 rounded-full px-5 py-3 shadow-xl">
            <PenLine size={16} /> {t("Edit page")}
          </button>
        )}

        {adding !== null && (
          <AddSectionDialog
            kind={kind}
            onClose={() => setAdding(null)}
            onPick={(type: SectionType) => {
              const s = newSection(type);
              change((all) => [...all.slice(0, adding), s, ...all.slice(adding)]);
              setAdding(null);
              setTimeout(() => document.getElementById(`section-${s.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
            }}
          />
        )}
        {panel?.kind === "theme" && (
          <Drawer title={t("Theme")} onClose={() => setPanel(null)}>
            <ThemePanel value={themeDraft ?? theme} onChange={setTheme} />
            <p className="text-xs text-ink-500">{t("Changes show on the page right away. Members can still pick their own colors for the private area.")}</p>
          </Drawer>
        )}
        {panel?.kind === "page" && meta && (
          <Drawer title={t("Page settings")} onClose={() => setPanel(null)}>
            <Toggle
              checked={meta.enabled}
              onChange={(enabled) => setPageMeta({ enabled })}
              label={t("Show to visitors")}
              hint={t("Visitors can switch between your personal and professional pages at the top of the site.")}
            />
            <Field label={t("The site opens on")} hint={t("The page people see first when they visit your site's address.")}>
              <Segmented value={meta.landing} onChange={(landing) => setPageMeta({ landing })} options={[["personal", t("Personal")], ["professional", t("Professional")]]} />
            </Field>
            <p className="text-xs text-ink-500">{t("Changes take effect when you save.")}</p>
            <div className="space-y-2 border-t border-ink-200 pt-5">
              <p className="text-sm font-medium">{t("Fill it from LinkedIn")}</p>
              <p className="text-xs text-ink-500">{t("Bring over your headline, about, jobs, schools and skills from LinkedIn's data export.")}</p>
              <button className="btn-secondary" onClick={() => setPanel({ kind: "linkedin" })}><FileUp size={16} /> {t("Import from LinkedIn")}</button>
            </div>
          </Drawer>
        )}
        {panel?.kind === "linkedin" && (
          <Drawer title={t("Import from LinkedIn")} onClose={() => setPanel(null)}>
            <LinkedInImport
              onImport={(fill) => {
                change((all) => fill(all));
                setPanel(null);
              }}
            />
          </Drawer>
        )}
        {panelSection && (
          <Drawer title={t("{0} settings", [SECTION_INFO[panelSection.type].name])} onClose={() => setPanel(null)}>
            <SectionSettings s={panelSection} set={(patch) => update(panelSection.id, patch)} />
          </Drawer>
        )}
      </HomeDataContext.Provider>
    </EditingContext.Provider>
  );
}

/** At the end of the home page, when visitors can join from it. */
function JoinBand({ mode, name }: { mode: "request" | "open"; name: string }) {
  return (
    <section className="border-t border-ink-200 bg-primary-50/60">
      <div className="mx-auto flex max-w-6xl flex-col items-center gap-4 px-4 py-14 text-center sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight">{t("Want to be part of {0}?", [name])}</h2>
        <p className="max-w-xl text-ink-600">
          {mode === "request"
            ? t("Ask to join. An admin looks at each request, and you can sign in once they say yes.")
            : t("Make an account to see the members' feed, photos and messages.")}
        </p>
        <Link to="/join" className="btn-primary px-5 py-2.5">{mode === "request" ? t("Ask to join") : t("Join")}</Link>
      </div>
    </section>
  );
}

function SetupBanner() {
  return (
    <div className="border-b border-primary-200 bg-primary-50">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3 text-sm sm:px-6">
        <Sparkles size={18} className="text-primary-600" />
        <p className="mr-auto"><strong>{t("Your new site is running.")}</strong> {t("Create the admin account to start making it yours.")}</p>
        <Link to="/setup" className="btn-primary py-1.5">{t("Set up site")}</Link>
      </div>
    </div>
  );
}

const DISMISSED = "nl-getting-started-dismissed";

/** First steps for a new admin, until they save their own home page. */
function GettingStarted({ onEdit }: { onEdit: (openTheme?: boolean) => void }) {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(DISMISSED) === "1";
    } catch {
      return false;
    }
  });
  if (hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(DISMISSED, "1");
    } catch {
      // nothing to remember it in
    }
  };
  const steps = [
    { icon: Settings2, title: t("Name it and add a logo"), body: t("Your site's name, logo, footer, and email for invitations."), action: <Link className="btn-secondary py-1.5" to="/app/admin/site">{t("Site settings")}</Link> },
    { icon: LayoutTemplate, title: t("Make the home page yours"), body: t("Change the words, add photos, and arrange sections."), action: <button className="btn-primary py-1.5" onClick={() => onEdit()}>{t("Edit page")}</button> },
    { icon: Palette, title: t("Pick your colors"), body: t("Choose a palette, light or dark, and a typeface."), action: <button className="btn-secondary py-1.5" onClick={() => onEdit(true)}>{t("Choose theme")}</button> },
    { icon: Images, title: t("Share some photos"), body: t("Albums you make public appear here and in the gallery."), action: <Link className="btn-secondary py-1.5" to="/app/albums">{t("Albums")}</Link> },
    { icon: UserPlus, title: t("Invite your people"), body: t("Family and friends get a private feed and messages."), action: <Link className="btn-secondary py-1.5" to="/app/invite">{t("Invite")}</Link> },
  ];
  return (
    <div className="border-b border-ink-200 bg-surface">
      <div className="relative mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <button onClick={dismiss} className="btn-ghost absolute top-4 right-2 px-2 sm:right-4" aria-label={t("Dismiss")}><X size={18} /></button>
        <p className="text-sm font-semibold tracking-wider text-primary-600 uppercase">{t("Getting started")}</p>
        <h2 className="mt-1 text-2xl font-semibold tracking-tight">{t("Welcome! Here's how to set up your site.")}</h2>
        <p className="mt-1 text-ink-500">{t("This is the starter page your visitors see. Only admins see this box.")}</p>
        <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {steps.map(({ icon: Icon, title, body, action }, i) => (
            <li key={title} className="flex flex-col rounded-xl border border-ink-200 bg-ink-50 p-4">
              <div className="flex items-center gap-2 text-sm text-ink-500">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-100 text-primary-700"><Icon size={16} /></span>
                {t("Step {0}", [i + 1])}
              </div>
              <h3 className="mt-3 font-semibold">{title}</h3>
              <p className="mt-1 mb-4 flex-1 text-sm text-ink-500">{body}</p>
              <div>{action}</div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
