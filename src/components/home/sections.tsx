import { sized } from "../../lib/media";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, Award, BookOpen, Briefcase, Calendar, Camera, Coffee, Download, Gift, Globe, GraduationCap, Heart, Home,
  ImageIcon, Link2, Lock, Mail, MapPin, MessageSquare, Mountain, Music, Newspaper, Phone, Plus, Sparkles, Star, Sun, Trash2,
  Users, X, type LucideIcon,
} from "lucide-react";
import {
  newFeaturedItem, newTimelineItem, safeHref,
  type Background, type CardsSection, type ContactSection, type CtaSection, type FeaturedItem, type FeaturedSection,
  type GallerySection, type HeroSection, type StatsSection,
  type ImageSection, type ProfileSection, type Section, type SkillsSection, type SplitSection, type TextSection,
  type TimelineSection, type UpdatesSection, type Width,
} from "../../lib/home";
import { useSite } from "../../lib/site";
import type { Album, PublicPost } from "../../lib/types";
import { timeAgo } from "../../lib/format";
import MediaGrid from "../MediaGrid";
import RichText from "../RichText";
import AlbumGrid from "../AlbumGrid";
import { Buttons, EditText, ImageControls, SmartLink, useEditing, type Surface } from "./editable";
import { t } from "../../lib/i18n";
import { rich } from "../../lib/rich";

/** Public albums and posts, fetched once for every section that shows them. */
export const HomeDataContext = createContext<{ albums: Album[] | null; posts: PublicPost[] | null }>({ albums: null, posts: null });

export const ICONS: Record<string, LucideIcon> = {
  camera: Camera, heart: Heart, star: Star, sparkles: Sparkles, users: Users, home: Home, calendar: Calendar,
  map: MapPin, mountain: Mountain, sun: Sun, music: Music, book: BookOpen, coffee: Coffee, gift: Gift,
  mail: Mail, globe: Globe, newspaper: Newspaper, lock: Lock, image: ImageIcon,
};

type Props<S extends Section> = { s: S; set: (patch: Partial<S>) => void };

const widths: Record<Width, string> = { narrow: "max-w-3xl", normal: "max-w-6xl", wide: "max-w-7xl" };
const backgrounds: Record<Background, string> = {
  plain: "",
  muted: "bg-ink-100/70",
  tint: "bg-gradient-to-br from-primary-50 via-surface to-accent-50",
  bold: "bg-primary-600 text-on-primary",
};

/** Padding, width and background shared by every section except the header. */
function Shell({ s, children, className = "" }: { s: Section; children: ReactNode; className?: string }) {
  const center = s.align === "center";
  return (
    <section className={`${backgrounds[s.bg ?? "plain"]} px-4 py-16 sm:px-6 sm:py-24`}>
      <div className={`mx-auto ${widths[s.width ?? "normal"]} ${center ? "text-center" : ""} ${className}`}>{children}</div>
    </section>
  );
}

const eyebrowCls = (s: Section) =>
  `mb-3 text-sm font-semibold tracking-wider uppercase ${s.bg === "bold" ? "opacity-80" : "text-primary-600"}`;
const headingCls = "text-3xl font-semibold tracking-tight text-balance sm:text-4xl";
const bodyCls = "text-lg leading-relaxed opacity-80";
const surfaceOf = (s: Section): Surface => (s.bg === "bold" ? "bold" : "page");

function Hero({ s, set }: Props<HeroSection>) {
  const hasImage = s.look === "image" && s.image;
  const night = s.look !== "soft";
  const heights = { compact: "py-20 sm:py-28", tall: "min-h-[78vh] py-24", full: "min-h-[calc(100svh-4rem)] py-24" };
  const center = s.align !== "left";
  return (
    <section
      className={`relative isolate flex flex-col justify-center px-4 sm:px-6 ${heights[s.height]} ${
        s.look === "soft" ? "bg-gradient-to-br from-primary-100 via-surface to-accent-100 text-ink-900"
          : hasImage ? "overflow-hidden bg-black text-white" : "aurora"
      }`}
    >
      {hasImage && (
        <>
          <img src={sized(s.image!, 1920)} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-b from-black/30 via-black/35 to-black/70" />
        </>
      )}
      {night && !hasImage && <Stars />}
      <div className={`relative mx-auto w-full max-w-5xl ${center ? "text-center" : ""}`}>
        <EditText
          value={s.eyebrow}
          onChange={(eyebrow) => set({ eyebrow })}
          placeholder={t("Small label")}
          className={`mb-6 inline-block rounded-full px-3.5 py-1 text-xs font-semibold tracking-widest uppercase ${
            night ? "border border-white/20 bg-white/10 text-white/90 backdrop-blur" : "bg-primary-100 text-primary-700"
          }`}
        />
        <EditText
          as="h1"
          value={s.title}
          onChange={(title) => set({ title })}
          placeholder={t("Your headline")}
          className="text-5xl leading-[1.05] font-semibold tracking-tight text-balance sm:text-7xl"
        />
        <EditText
          value={s.subtitle}
          onChange={(subtitle) => set({ subtitle })}
          placeholder={t("A sentence or two of welcome")}
          multiline
          className={`mt-6 max-w-2xl text-lg text-balance sm:text-xl ${center ? "mx-auto" : ""} ${night ? "text-white/80" : "text-ink-600"}`}
        />
        <Buttons
          buttons={s.buttons}
          onChange={(buttons) => set({ buttons })}
          surface={night ? "night" : "page"}
          className={`mt-10 ${center ? "justify-center" : ""}`}
        />
      </div>
      {s.look === "image" && (
        <ImageControls value={s.image} onChange={(image) => set({ image })} label={t("background")} className="absolute bottom-4 left-4" />
      )}
      {night && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-white/25 to-transparent" />}
    </section>
  );
}

/** A faint scatter of stars for the night sky. */
function Stars() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10 opacity-60"
      style={{
        backgroundImage:
          "radial-gradient(1px 1px at 12% 22%, #fff9, transparent), radial-gradient(1px 1px at 28% 68%, #fff7, transparent)," +
          "radial-gradient(1.5px 1.5px at 46% 18%, #fffa, transparent), radial-gradient(1px 1px at 63% 44%, #fff6, transparent)," +
          "radial-gradient(1px 1px at 78% 12%, #fff9, transparent), radial-gradient(1.5px 1.5px at 88% 58%, #fff8, transparent)," +
          "radial-gradient(1px 1px at 8% 82%, #fff6, transparent), radial-gradient(1px 1px at 54% 86%, #fff5, transparent)",
      }}
    />
  );
}

function Text({ s, set }: Props<TextSection>) {
  return (
    <Shell s={s}>
      <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
      <EditText value={s.body} onChange={(body) => set({ body })} placeholder={t("Write something…")} multiline className={`mt-5 ${bodyCls}`} />
    </Shell>
  );
}

/** Stand-in artwork when a section has no photo yet. */
function ArtPanel({ className = "" }: { className?: string }) {
  return (
    <div className={`aurora flex items-center justify-center ${className}`}>
      <img src="/favicon.svg" alt="" className="h-16 w-16 opacity-80 drop-shadow-2xl" />
    </div>
  );
}

function Split({ s, set }: Props<SplitSection>) {
  return (
    <Shell s={{ ...s, align: "left" }}>
      <div className="grid items-center gap-10 md:grid-cols-2 md:gap-16">
        <div className={`relative ${s.side === "right" ? "md:order-2" : ""}`}>
          {s.image ? (
            <img src={sized(s.image, 960)} alt="" className="aspect-[4/3] w-full rounded-3xl object-cover shadow-xl" />
          ) : (
            <ArtPanel className="aspect-[4/3] w-full rounded-3xl shadow-xl" />
          )}
          <ImageControls value={s.image} onChange={(image) => set({ image })} className="absolute bottom-4 left-4" />
        </div>
        <div>
          <EditText value={s.eyebrow} onChange={(eyebrow) => set({ eyebrow })} placeholder={t("Small label")} className={eyebrowCls(s)} />
          <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
          <EditText value={s.body} onChange={(body) => set({ body })} placeholder={t("Tell the story…")} multiline className={`mt-5 ${bodyCls}`} />
          <Buttons buttons={s.buttons} onChange={(buttons) => set({ buttons })} surface={surfaceOf(s)} className="mt-8" />
        </div>
      </div>
    </Shell>
  );
}

function IconPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[value] ?? Star;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-100 text-primary-700 ring-2 ring-transparent hover:ring-primary-400" title={t("Change icon")}>
        <Icon size={22} />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-30 mt-2 grid w-64 grid-cols-6 gap-1 rounded-xl border border-ink-200 bg-surface p-2 text-ink-700 shadow-2xl">
          {Object.entries(ICONS).map(([name, I]) => (
            <button key={name} type="button" title={name} onClick={() => { onChange(name); setOpen(false); }}
              className={`flex h-9 w-9 items-center justify-center rounded-lg hover:bg-ink-100 ${name === value ? "bg-primary-100 text-primary-700" : ""}`}>
              <I size={18} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Cards({ s, set }: Props<CardsSection>) {
  const editing = useEditing();
  const cols = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-2 lg:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4" }[s.columns];
  const setItem = (i: number, patch: Partial<CardsSection["items"][number]>) =>
    set({ items: s.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  return (
    <Shell s={s}>
      <div className={`mx-auto mb-12 max-w-2xl ${s.align === "left" ? "mx-0" : "text-center"}`}>
        <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
        <EditText value={s.intro} onChange={(intro) => set({ intro })} placeholder={t("An optional introduction")} multiline className={`mt-4 ${bodyCls}`} />
      </div>
      <div className={`grid gap-5 text-left ${cols}`}>
        {s.items.map((it, i) => {
          const Icon = ICONS[it.icon] ?? Star;
          const body = (
            <>
              {editing ? <IconPicker value={it.icon} onChange={(icon) => setItem(i, { icon })} /> : (
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-100 text-primary-700 transition group-hover:scale-105">
                  <Icon size={22} />
                </div>
              )}
              <EditText as="h3" value={it.title} onChange={(title) => setItem(i, { title })} placeholder={t("Title")} className="mt-5 text-lg font-semibold" />
              <EditText value={it.body} onChange={(b) => setItem(i, { body: b })} placeholder={t("A short description")} multiline className="mt-2 leading-relaxed text-ink-600" />
              {it.href && !editing && <ArrowRight size={18} className="absolute top-6 right-6 text-ink-300 transition group-hover:translate-x-0.5 group-hover:text-primary-600" />}
              {editing && (
                <div className="mt-4 flex items-center gap-2 border-t border-ink-100 pt-3">
                  <input className="input py-1 font-mono text-xs" placeholder={t("Link (optional)")} value={it.href ?? ""} onChange={(e) => setItem(i, { href: e.target.value || undefined })} />
                  <button type="button" className="btn-ghost px-2 text-rose-600" aria-label={t("Remove card")} onClick={() => set({ items: s.items.filter((_, j) => j !== i) })}>
                    <Trash2 size={16} />
                  </button>
                </div>
              )}
            </>
          );
          const cls = "card group relative block p-6 text-ink-900 transition hover:-translate-y-0.5 hover:shadow-lg";
          return it.href && !editing
            ? <SmartLink key={i} href={it.href} className={cls}>{body}</SmartLink>
            : <div key={i} className={cls}>{body}</div>;
        })}
        {editing && s.items.length < 12 && (
          <button type="button" onClick={() => set({ items: [...s.items, { icon: "star", title: t("New card"), body: "" }] })}
            className="flex min-h-40 items-center justify-center gap-2 rounded-xl border-2 border-dashed border-current/25 text-sm font-medium opacity-70 hover:opacity-100">
            <Plus size={16} /> {t("Add card")}
          </button>
        )}
      </div>
    </Shell>
  );
}

function Photo({ s, set }: Props<ImageSection>) {
  const editing = useEditing();
  if (!s.image && !editing) return null;
  return (
    <Shell s={s}>
      <figure className="relative">
        {s.image ? (
          <img src={sized(s.image, 1920)} alt={s.caption} className="w-full rounded-3xl object-cover shadow-xl" />
        ) : (
          <div className="flex aspect-[16/7] items-center justify-center rounded-3xl border-2 border-dashed border-current/25 text-sm opacity-60">
            {t("Add a photo to show it here")}
          </div>
        )}
        <ImageControls value={s.image} onChange={(image) => set({ image })} className="absolute bottom-4 left-4" />
        <EditText as="figcaption" value={s.caption} onChange={(caption) => set({ caption })} placeholder={t("Caption (optional)")} className="mt-4 text-center text-sm opacity-70" />
      </figure>
    </Shell>
  );
}

function EmptyHint({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border-2 border-dashed border-current/20 p-10 text-center text-sm opacity-70">{children}</div>;
}

function Gallery({ s, set }: Props<GallerySection>) {
  const editing = useEditing();
  const { albums } = useContext(HomeDataContext);
  if (!albums || (albums.length === 0 && !editing)) return null;
  return (
    <Shell s={{ ...s, align: "left" }}>
      <div className="mb-10 flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
          <EditText value={s.intro} onChange={(intro) => set({ intro })} placeholder={t("An optional introduction")} multiline className={`mt-3 ${bodyCls}`} />
        </div>
        {albums.length > 0 && (
          <Link to="/gallery" className="inline-flex items-center gap-1 text-sm font-medium hover:underline">
            {t("See all albums")} <ArrowRight size={16} />
          </Link>
        )}
      </div>
      {albums.length > 0 ? <AlbumGrid albums={albums.slice(0, s.limit)} /> : (
        <EmptyHint>
          {rich("Public albums show up here. Create one in <0>Albums</0> and make it public. Visitors won't see this section until then.", [(text) => <Link className="font-medium underline" to="/app/albums">{text}</Link>])}
        </EmptyHint>
      )}
    </Shell>
  );
}

function Updates({ s, set }: Props<UpdatesSection>) {
  const editing = useEditing();
  const { posts } = useContext(HomeDataContext);
  if (!posts || (posts.length === 0 && !editing)) return null;
  return (
    <Shell s={{ ...s, align: "left" }}>
      <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={`${headingCls} mb-10`} />
      {posts.length > 0 ? (
        <div className="space-y-5">
          {posts.slice(0, s.limit).map((p) => (
            <article key={p.id} className="card space-y-3 p-6 text-ink-900">
              <p className="text-xs font-medium tracking-wide text-ink-500 uppercase">
                {editing ? timeAgo(p.created_at) : <Link className="hover:underline" to={`/updates/${p.id}`} title={t("Open this post on its own page")}>{timeAgo(p.created_at)}</Link>}
              </p>
              {p.content && <RichText text={p.content} className="text-[1.05rem] leading-relaxed" media />}
              <MediaGrid urls={p.media_urls} />
            </article>
          ))}
        </div>
      ) : (
        <EmptyHint>
          {t("Posts marked public in the members' feed appear here. Visitors won't see this section until there is one.")}
        </EmptyHint>
      )}
    </Shell>
  );
}

function Cta({ s, set }: Props<CtaSection>) {
  const night = s.bg === "bold";
  return (
    <section className="px-4 py-16 sm:px-6 sm:py-24">
      <div className={`mx-auto ${widths[s.width ?? "normal"]} ${night ? "aurora" : backgrounds[s.bg ?? "plain"] + " border border-ink-200"} rounded-3xl px-6 py-16 text-center sm:px-16`}>
        {night && <Stars />}
        <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={`${headingCls} mx-auto max-w-2xl`} />
        <EditText value={s.body} onChange={(body) => set({ body })} placeholder={t("A short invitation")} multiline className={`mx-auto mt-5 max-w-xl ${bodyCls}`} />
        <Buttons buttons={s.buttons} onChange={(buttons) => set({ buttons })} surface={night ? "night" : "page"} className="mt-9 justify-center" />
      </div>
    </section>
  );
}

/** Cover, portrait, name, headline and place, on a card like a LinkedIn profile. */
function Profile({ s, set }: Props<ProfileSection>) {
  const editing = useEditing();
  const { settings } = useSite();
  return (
    <section className="px-4 pt-6 pb-4 sm:px-6 sm:pt-10">
      <div className="mx-auto max-w-5xl overflow-hidden rounded-3xl border border-ink-200 bg-surface text-ink-900 shadow-sm">
        <div className={`relative h-36 sm:h-52 ${s.cover ? "bg-black" : "aurora"}`}>
          {s.cover ? <img src={sized(s.cover, 1920)} alt="" className="h-full w-full object-cover" /> : <Stars />}
          <ImageControls value={s.cover} onChange={(cover) => set({ cover })} label={t("cover")} className="absolute right-4 bottom-4" />
        </div>
        <div className="px-6 pb-8 sm:px-10">
          <div className="relative -mt-16 mb-4 w-fit sm:-mt-20">
            {s.photo ? (
              <img src={sized(s.photo, 480)} alt={s.name} className="h-32 w-32 rounded-full object-cover ring-4 ring-surface sm:h-40 sm:w-40" />
            ) : (
              <div className="flex h-32 w-32 items-center justify-center rounded-full bg-primary-100 text-4xl font-semibold text-primary-700 ring-4 ring-surface sm:h-40 sm:w-40">
                {initials(s.name)}
              </div>
            )}
            <ImageControls value={s.photo} onChange={(photo) => set({ photo })} label={t("photo")} className="absolute -bottom-2 left-0" />
          </div>
          <EditText as="h1" value={s.name} onChange={(name) => set({ name })} placeholder={t("Your name")} className="text-3xl font-semibold tracking-tight sm:text-4xl" />
          <EditText value={s.headline} onChange={(headline) => set({ headline })} placeholder={t("Your headline")} multiline className="mt-2 max-w-3xl text-lg text-ink-700" />
          {(s.location || editing) && (
            <div className="mt-3 flex items-center gap-1.5 text-sm text-ink-500">
              <MapPin size={15} className="shrink-0" />
              <EditText as="span" value={s.location} onChange={(location) => set({ location })} placeholder={t("City, country")} />
            </div>
          )}
          {(s.status || editing) && (
            <div className="mt-3 inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-sm font-medium text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950 dark:text-emerald-200 dark:ring-emerald-800">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <EditText as="span" value={s.status} onChange={(status) => set({ status })} placeholder={t("Open to… (optional)")} />
            </div>
          )}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Buttons buttons={s.buttons} onChange={(buttons) => set({ buttons })} />
            {s.resume !== false && (editing || settings?.professional) && (
              editing ? (
                <span className="btn-secondary px-5 py-2.5 text-[0.95rem] opacity-80" title={t("Turn this off in the section's settings")}>
                  <Download size={16} /> {t("Download résumé")}
                </span>
              ) : (
                <Link to="/professional/resume" className="btn-secondary px-5 py-2.5 text-[0.95rem]"><Download size={16} /> {t("Download résumé")}</Link>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Picture cards for work to show off, like LinkedIn's "Featured". */
function Featured({ s, set }: Props<FeaturedSection>) {
  const editing = useEditing();
  const items = editing ? s.items : s.items.filter((it) => it.title || it.image);
  if (!editing && items.length === 0) return null;
  const setItem = (i: number, patch: Partial<FeaturedItem>) => set({ items: s.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  return (
    <Shell s={{ ...s, align: "left" }}>
      <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
      <EditText value={s.intro} onChange={(intro) => set({ intro })} placeholder={t("An optional introduction")} multiline className={`mt-4 ${bodyCls}`} />
      <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((it, i) => {
          const body = (
            <>
              <div className="relative aspect-[16/9] overflow-hidden bg-ink-100">
                {it.image
                  ? <img src={sized(it.image, 960)} alt="" className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]" />
                  : <ArtPanel className="h-full w-full" />}
                <ImageControls value={it.image} onChange={(image) => setItem(i, { image })} label={t("picture")} className="absolute bottom-3 left-3" />
              </div>
              <div className="flex flex-1 flex-col p-5">
                <div className="flex items-start gap-2">
                  <EditText as="h3" value={it.title} onChange={(title) => setItem(i, { title })} placeholder={t("Title")} className="flex-1 text-lg font-semibold" />
                  {it.href && !editing && <ArrowUpRight size={18} className="mt-1 shrink-0 text-ink-400 transition group-hover:text-primary-600" />}
                  {editing && (
                    <ItemTools index={i} count={s.items.length} label={t("Remove")} onMove={(to) => set({ items: moved(s.items, i, to) })}
                      onRemove={() => set({ items: s.items.filter((_, j) => j !== i) })} />
                  )}
                </div>
                <EditText value={it.body} onChange={(b) => setItem(i, { body: b })} placeholder={t("A short description")} multiline className="mt-2 leading-relaxed text-ink-600" />
                {it.href && !editing && <span className="mt-auto pt-4 text-sm font-medium text-primary-700">{hostOf(it.href)}</span>}
                {editing && (
                  <input className="input mt-4 py-1 font-mono text-xs" placeholder={t("Link (optional)")} value={it.href ?? ""} onChange={(e) => setItem(i, { href: e.target.value })} />
                )}
              </div>
            </>
          );
          const cls = "card group flex flex-col overflow-hidden text-ink-900 transition hover:-translate-y-0.5 hover:shadow-lg";
          return it.href && !editing
            ? <SmartLink key={i} href={it.href} className={cls}>{body}</SmartLink>
            : <div key={i} className={cls}>{body}</div>;
        })}
      </div>
      {editing && s.items.length < 12 && (
        <div className="mt-6"><AddItem onClick={() => set({ items: [...s.items, newFeaturedItem()] })}>{t("Add card")}</AddItem></div>
      )}
    </Shell>
  );
}

/** A row of big numbers. */
function Stats({ s, set }: Props<StatsSection>) {
  const editing = useEditing();
  const items = editing ? s.items : s.items.filter((it) => it.value);
  if (!editing && items.length === 0) return null;
  return (
    <Shell s={s}>
      {(s.heading || editing) && (
        <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading (optional)")} className={`${headingCls} mb-10`} />
      )}
      <dl className={`grid gap-8 sm:grid-cols-2 ${items.length >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        {items.map((it, i) => (
          <div key={i} className="relative">
            <EditText as="dt" value={it.value} onChange={(value) => set({ items: s.items.map((x, j) => (j === i ? { ...x, value } : x)) })}
              placeholder="10+" className={`text-5xl font-semibold tracking-tight sm:text-6xl ${s.bg === "bold" ? "" : "text-primary-600"}`} />
            <EditText as="dd" value={it.label} onChange={(label) => set({ items: s.items.map((x, j) => (j === i ? { ...x, label } : x)) })}
              placeholder={t("What it counts")} className="mt-2 text-base opacity-75" />
            {editing && (
              <button type="button" className="absolute top-0 right-0 rounded-md p-1 text-ink-400 hover:text-rose-600" aria-label={t("Remove")}
                onClick={() => set({ items: s.items.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
            )}
          </div>
        ))}
      </dl>
      {editing && s.items.length < 8 && (
        <div className="mt-8"><AddItem onClick={() => set({ items: [...s.items, { value: "", label: "" }] })}>{t("Add number")}</AddItem></div>
      )}
    </Shell>
  );
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

const TIMELINE_ICONS: Record<TimelineSection["kind"], LucideIcon> = { work: Briefcase, school: GraduationCap, award: Award };

/** Small up, down and remove buttons for one entry of a list, while editing. */
function ItemTools({ index, count, onMove, onRemove, label }: { index: number; count: number; onMove: (to: number) => void; onRemove: () => void; label: string }) {
  const tool = "flex h-7 w-7 items-center justify-center rounded-md text-ink-500 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-30";
  return (
    <div className="flex shrink-0 items-start gap-0.5">
      <button type="button" className={tool} title={t("Move up")} disabled={index === 0} onClick={() => onMove(index - 1)}><ArrowUp size={14} /></button>
      <button type="button" className={tool} title={t("Move down")} disabled={index === count - 1} onClick={() => onMove(index + 1)}><ArrowDown size={14} /></button>
      <button type="button" className={`${tool} hover:text-rose-600`} title={label} aria-label={label} onClick={onRemove}><Trash2 size={14} /></button>
    </div>
  );
}

function moved<T>(list: T[], from: number, to: number) {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

function AddItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-lg border-2 border-dashed border-current/25 px-3 py-2 text-sm font-medium opacity-70 hover:opacity-100">
      <Plus size={14} /> {children}
    </button>
  );
}

/** Jobs, schools or awards, newest first, along a line. */
function Timeline({ s, set }: Props<TimelineSection>) {
  const editing = useEditing();
  const Icon = TIMELINE_ICONS[s.kind] ?? Briefcase;
  const setItem = (i: number, patch: Partial<TimelineSection["items"][number]>) =>
    set({ items: s.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  if (!editing && s.items.length === 0) return null;
  return (
    <Shell s={{ ...s, align: "left" }}>
      <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={`${headingCls} mb-10`} />
      <ol className="relative space-y-8">
        {s.items.map((it, i) => (
          <li key={i} className="relative flex gap-4 sm:gap-5">
            {i < s.items.length - 1 && <span aria-hidden className="absolute top-12 bottom-[-2rem] left-[1.375rem] w-px bg-current/15" />}
            <span className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${s.bg === "bold" ? "bg-white/15" : "bg-primary-100 text-primary-700"}`}>
              <Icon size={20} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <EditText as="h3" value={it.title} onChange={(title) => setItem(i, { title })} placeholder={t("Role or degree")} className="text-lg font-semibold" />
                  <div className="flex flex-wrap items-baseline gap-x-2 opacity-80">
                    <EditText as="span" value={it.org} onChange={(org) => setItem(i, { org })} placeholder={t("Company or school")} className="font-medium" />
                    {(it.place || editing) && <span aria-hidden className="opacity-50">·</span>}
                    <EditText as="span" value={it.place} onChange={(place) => setItem(i, { place })} placeholder={t("Place")} />
                  </div>
                  <EditText value={it.dates} onChange={(dates) => setItem(i, { dates })} placeholder={t("2019 – now")} className="mt-0.5 text-sm opacity-60" />
                </div>
                {editing && (
                  <ItemTools index={i} count={s.items.length} label={t("Remove")} onMove={(to) => set({ items: moved(s.items, i, to) })}
                    onRemove={() => set({ items: s.items.filter((_, j) => j !== i) })} />
                )}
              </div>
              <EditText value={it.body} onChange={(body) => setItem(i, { body })} placeholder={t("What you did, learned or achieved (optional)")} multiline className="mt-3 leading-relaxed opacity-80" />
            </div>
          </li>
        ))}
      </ol>
      {editing && s.items.length < 60 && (
        <div className="mt-8"><AddItem onClick={() => set({ items: [...s.items, newTimelineItem()] })}>{t("Add entry")}</AddItem></div>
      )}
    </Shell>
  );
}

function Skills({ s, set }: Props<SkillsSection>) {
  const editing = useEditing();
  if (!editing && s.items.length === 0) return null;
  const chip = s.bg === "bold" ? "bg-white/15" : "bg-primary-50 text-primary-800 ring-1 ring-primary-200";
  return (
    <Shell s={{ ...s, align: "left" }}>
      <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
      <EditText value={s.intro} onChange={(intro) => set({ intro })} placeholder={t("An optional introduction")} multiline className={`mt-4 ${bodyCls}`} />
      <ul className="mt-8 flex flex-wrap gap-2.5">
        {s.items.map((it, i) => (
          <li key={i} className={`inline-flex items-center gap-1 rounded-full px-4 py-1.5 text-sm font-medium ${chip}`}>
            <EditText as="span" value={it.title} placeholder={t("Skill")}
              onChange={(title) => set({ items: s.items.map((x, j) => (j === i ? { title } : x)) })} />
            {editing && (
              <button type="button" className="-mr-2 rounded-full p-1 opacity-60 hover:opacity-100" aria-label={t("Remove")}
                onClick={() => set({ items: s.items.filter((_, j) => j !== i) })}>
                <X size={12} />
              </button>
            )}
          </li>
        ))}
        {editing && s.items.length < 60 && (
          <li><AddItem onClick={() => set({ items: [...s.items, { title: t("New skill") }] })}>{t("Add skill")}</AddItem></li>
        )}
      </ul>
    </Shell>
  );
}

/** Where to reach you: email, phone, links elsewhere and the site's contact form. */
function Contact({ s, set }: Props<ContactSection>) {
  const editing = useEditing();
  const { settings } = useSite();
  const row = "flex items-center gap-3 rounded-xl border border-current/15 px-4 py-3 transition hover:border-current/40";
  const icon = `flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${s.bg === "bold" ? "bg-white/15" : "bg-primary-100 text-primary-700"}`;
  const form = s.form !== false && settings?.contact_form;
  const setItem = (i: number, patch: Partial<ContactSection["items"][number]>) =>
    set({ items: s.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  return (
    <div id="contact" className="scroll-mt-20">
      <Shell s={{ ...s, align: "left" }}>
        <EditText as="h2" value={s.heading} onChange={(heading) => set({ heading })} placeholder={t("Heading")} className={headingCls} />
        <EditText value={s.body} onChange={(body) => set({ body })} placeholder={t("A short invitation")} multiline className={`mt-4 ${bodyCls}`} />
        {editing ? (
          <div className="mt-8 space-y-3 text-sm">
            <label className="flex items-center gap-3"><span className={icon}><Mail size={16} /></span>
              <input className="input" type="email" placeholder={t("Email address (optional)")} value={s.email} onChange={(e) => set({ email: e.target.value })} />
            </label>
            <label className="flex items-center gap-3"><span className={icon}><Phone size={16} /></span>
              <input className="input" type="tel" placeholder={t("Phone number (optional)")} value={s.phone} onChange={(e) => set({ phone: e.target.value })} />
            </label>
            {s.items.map((it, i) => (
              <div key={i} className="flex items-center gap-3">
                <span className={icon}><Link2 size={16} /></span>
                <input className="input w-40 shrink-0" placeholder={t("LinkedIn")} value={it.label} onChange={(e) => setItem(i, { label: e.target.value })} />
                <input className="input font-mono" placeholder="https://…" value={it.href} onChange={(e) => setItem(i, { href: e.target.value })} />
                <button type="button" className="btn-ghost px-2 text-rose-600" aria-label={t("Remove")} onClick={() => set({ items: s.items.filter((_, j) => j !== i) })}><Trash2 size={16} /></button>
              </div>
            ))}
            {s.items.length < 12 && <AddItem onClick={() => set({ items: [...s.items, { label: "", href: "" }] })}>{t("Add link")}</AddItem>}
            <label className="flex items-center gap-2 pt-2">
              <input type="checkbox" className="accent-primary-600" checked={s.form !== false} onChange={(e) => set({ form: e.target.checked })} />
              {t("Show a \"Send a message\" button")}
              {!settings?.contact_form && <span className="opacity-60">{t("(needs a contact email and email set up in Site settings)")}</span>}
            </label>
          </div>
        ) : (
          <div className="mt-8 grid gap-3 sm:grid-cols-2">
            {s.email && <a className={row} href={`mailto:${s.email}`}><span className={icon}><Mail size={16} /></span><span className="truncate">{s.email}</span></a>}
            {s.phone && <a className={row} href={`tel:${s.phone.replace(/[^\d+]/g, "")}`}><span className={icon}><Phone size={16} /></span>{s.phone}</a>}
            {s.items.filter((it) => it.href).map((it, i) => (
              <a key={i} className={row} href={safeHref(it.href)} target="_blank" rel="noreferrer me">
                <span className={icon}><Globe size={16} /></span>
                <span className="min-w-0"><span className="block font-medium">{it.label || hostOf(it.href)}</span>{it.label && <span className="block truncate text-xs opacity-60">{hostOf(it.href)}</span>}</span>
              </a>
            ))}
            {form && <Link className={row} to="/contact"><span className={icon}><MessageSquare size={16} /></span>{t("Send a message")}</Link>}
          </div>
        )}
      </Shell>
    </div>
  );
}

function hostOf(href: string) {
  try {
    const u = new URL(href);
    return (u.host + u.pathname).replace(/^www\./, "").replace(/\/$/, "");
  } catch {
    return href;
  }
}

export function SectionView({ s, set }: { s: Section; set: (patch: Partial<Section>) => void }) {
  switch (s.type) {
    case "hero": return <Hero s={s} set={set} />;
    case "text": return <Text s={s} set={set} />;
    case "split": return <Split s={s} set={set} />;
    case "cards": return <Cards s={s} set={set} />;
    case "image": return <Photo s={s} set={set} />;
    case "gallery": return <Gallery s={s} set={set} />;
    case "updates": return <Updates s={s} set={set} />;
    case "cta": return <Cta s={s} set={set} />;
    case "profile": return <Profile s={s} set={set} />;
    case "timeline": return <Timeline s={s} set={set} />;
    case "skills": return <Skills s={s} set={set} />;
    case "contact": return <Contact s={s} set={set} />;
    case "featured": return <Featured s={s} set={set} />;
    case "stats": return <Stats s={s} set={set} />;
  }
}
