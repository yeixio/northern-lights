import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Cake, Camera, Mail, Pencil } from "lucide-react";
import Avatar from "../../components/Avatar";
import ContentMenu, { type Request } from "../../components/ContentMenu";
import Spinner from "../../components/Spinner";
import { birthdayText, monthNames } from "../../lib/events";
import { displayName, type Post, type Profile } from "../../lib/types";
import { fromSite, type FeedPost } from "../feed";
import HubPostCard from "../HubPostCard";
import SiteBadge from "../SiteBadge";
import { call, updateSite, useSites, withSiteAuthor } from "../sites";
import { t } from "../../lib/i18n";

const PAGE = 30;

/** One member of one site: who they are and what they posted. /person?site=<site url>&id=<person id> */
export default function HubPerson() {
  const [params] = useSearchParams();
  const site = useSites().find((s) => s.url === params.get("site") && !s.signedOut);
  const id = params.get("id");
  const [person, setPerson] = useState<Profile | null>(null);
  const [posts, setPosts] = useState<FeedPost[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ first_name: "", last_name: "", display_name: "", bio: "", month: "", day: "" });
  const isMe = Boolean(site && id === site.user.id);
  const request: Request = (method, path, body) => call(site!, method, path, body);

  const load = useCallback(async () => {
    if (!site || !id) return setError(t("This person is no longer here."));
    try {
      const [p, rows, blocks] = await Promise.all([
        call<Profile>(site, "GET", `/api/people/${id}`),
        call<Post[]>(site, "GET", `/api/posts?author=${encodeURIComponent(id)}`),
        call<Profile[]>(site, "GET", "/api/blocks").catch(() => []),
      ]);
      setPerson(withSiteAuthor(site, p));
      setPosts(rows.map((r) => fromSite(site, r)));
      setHasMore(rows.length >= PAGE);
      setBlocked(blocks.some((b) => b.id === id));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [site?.url, site?.token, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPerson(null);
    setPosts(null);
    setError(null);
    setEditing(false);
    void load();
  }, [load]);

  async function more() {
    const last = posts?.at(-1);
    if (!site || !id || !last) return;
    const rows = await call<Post[]>(site, "GET", `/api/posts?author=${encodeURIComponent(id)}&before=${encodeURIComponent(`${last.created_at},${last.id}`)}`);
    setHasMore(rows.length >= PAGE);
    setPosts((prev) => [...(prev ?? []), ...rows.map((r) => fromSite(site, r))]);
  }

  function startEditing() {
    if (!person) return;
    const [month = "", day = ""] = person.birthday?.split("-") ?? [];
    setForm({ first_name: person.first_name, last_name: person.last_name, display_name: person.display_name ?? "", bio: person.bio ?? "", month, day });
    setEditing(true);
  }

  /** Saves a change to the person's own profile, and keeps the app's copy of it current. */
  async function save(patch: Record<string, unknown>) {
    if (!site) return;
    setError(null);
    try {
      const p = await call<Profile>(site, "PATCH", "/api/me", patch);
      updateSite(site.url, { user: p });
      setPerson(withSiteAuthor(site, p));
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function newPhoto(file: File | undefined) {
    if (!site || !file) return;
    const form = new FormData();
    form.append("file", file);
    try {
      const [up] = await call<{ url: string }[]>(site, "POST", "/api/uploads", form);
      await save({ avatar_url: up.url });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!person) {
    return <div className="mx-auto max-w-2xl">{error ? <p className="card p-6 text-center text-ink-500">{error}</p> : <Spinner full />}</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <section className="card space-y-3 p-5">
        <div className="flex items-start gap-4">
          <div className="relative shrink-0">
            <Avatar profile={person} size="lg" />
            {isMe && (
              <label className="absolute -right-1 -bottom-1 cursor-pointer rounded-full bg-surface p-1.5 shadow ring-1 ring-ink-200" aria-label={t("Change photo")}>
                <Camera size={14} />
                <input type="file" accept="image/*" hidden onChange={(e) => void newPhoto(e.target.files?.[0])} />
              </label>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold">{displayName(person)}</h1>
            <div className="text-xs text-ink-500"><SiteBadge site={site!} /></div>
            {person.bio && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-600">{person.bio}</p>}
            {person.birthday && <p className="mt-1 flex items-center gap-1 text-sm text-ink-500"><Cake size={14} /> {t("Birthday: {0}", [birthdayText(person.birthday)])}</p>}
            {blocked && <p className="mt-2 text-sm text-ink-500">{t("You blocked this person, so their posts and messages are hidden from you.")}</p>}
          </div>
          {isMe ? (
            <button className="btn-secondary px-2" onClick={startEditing} aria-label={t("Edit profile")}><Pencil size={16} /></button>
          ) : (
            <ContentMenu request={request} person={{ id: person.id, name: displayName(person) }} blocked={blocked} onChange={() => void load()} />
          )}
        </div>
        {!isMe && !blocked && (
          <Link className="btn-primary w-full justify-center" to={`/messages?c=${encodeURIComponent(`${site!.url} ${person.id}`)}`}><Mail size={16} /> {t("Message")}</Link>
        )}
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {editing && (
          <form
            className="space-y-2 border-t border-ink-100 pt-3"
            onSubmit={(e) => {
              e.preventDefault();
              const { month, day, ...rest } = form;
              void save({ ...rest, birthday: month && day ? `${month}-${day}` : null });
            }}
          >
            <div className="grid grid-cols-2 gap-2">
              <input className="input" required placeholder={t("First name")} value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} />
              <input className="input" placeholder={t("Last name")} value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} />
            </div>
            <input className="input" placeholder={t("Display name (optional)")} value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
            <textarea className="input" placeholder={t("Bio")} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-ink-600">{t("Birthday (optional, no year)")}</span>
              <select className="input w-auto" aria-label={t("Birthday month")} value={form.month} onChange={(e) => setForm({ ...form, month: e.target.value })}>
                <option value="">{t("Month")}</option>
                {monthNames.map((name, i) => <option key={name} value={String(i + 1).padStart(2, "0")}>{name}</option>)}
              </select>
              <select className="input w-auto" aria-label={t("Birthday day")} value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })}>
                <option value="">{t("Day")}</option>
                {Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, "0")).map((d) => <option key={d} value={d}>{Number(d)}</option>)}
              </select>
            </div>
            <div className="flex gap-2">
              <button className="btn-primary">{t("Save")}</button>
              <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>{t("Cancel")}</button>
            </div>
          </form>
        )}
      </section>

      {!posts && <Spinner full />}
      {posts?.length === 0 && <p className="py-8 text-center text-ink-500">{t("No posts yet.")}</p>}
      {posts?.map((p) => <HubPostCard key={p.key} post={p} onChange={() => void load()} />)}
      {hasMore && <div className="flex justify-center"><button className="btn-secondary" onClick={() => void more()}>{t("Show older posts")}</button></div>}
    </div>
  );
}
