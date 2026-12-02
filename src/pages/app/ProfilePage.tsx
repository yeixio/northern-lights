import { Cake } from "lucide-react";
import { birthdayText, monthNames } from "../../lib/events";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Mail } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { uploadFiles } from "../../lib/storage";
import { useAuth } from "../../auth/AuthProvider";
import { displayName, type Profile } from "../../lib/types";
import Avatar from "../../components/Avatar";
import ImagePicker from "../../components/ImagePicker";
import PostCard from "../../components/PostCard";
import Spinner from "../../components/Spinner";
import ContentMenu, { webRequest } from "../../components/ContentMenu";
import { MorePosts, usePosts } from "./Feed";
import { t } from "../../lib/i18n";

export default function ProfilePage() {
  const { id } = useParams();
  const { user: me, refresh } = useAuth();
  const [person, setPerson] = useState<Profile | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ first_name: "", last_name: "", display_name: "", bio: "" });
  // Birthday as a month and a day; both empty means none.
  const [born, setBorn] = useState({ month: "", day: "" });
  const { posts, reload, hasMore, loadMore } = usePosts(id);
  const isMe = me?.id === id;
  const [blocked, setBlocked] = useState(false);

  const loadBlocked = () => api.get<Profile[]>("/api/blocks").then((list) => setBlocked(list.some((p) => p.id === id)));
  useEffect(() => void loadBlocked(), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    api.get<Profile>(`/api/people/${id}`).then((p) => {
      setPerson(p);
      setForm({ first_name: p.first_name, last_name: p.last_name, display_name: p.display_name ?? "", bio: p.bio ?? "" });
      const [month = "", day = ""] = p.birthday?.split("-") ?? [];
      setBorn({ month, day });
    });
  }, [id]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      setPerson(await api.patch<Profile>("/api/me", { ...form, birthday: born.month && born.day ? `${born.month}-${born.day}` : null }));
      setEditing(false);
      await refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function changeAvatar([file]: File[]) {
    if (!file) return;
    try {
      const [up] = await uploadFiles([file]);
      setPerson(await api.patch<Profile>("/api/me", { avatar_url: up.url }));
      await refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (!person) return <Spinner full />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <section className="card overflow-hidden">
        <div className="aurora h-28" />
        <div className="-mt-12 space-y-3 p-4">
          <div className="flex items-end justify-between">
            <div className="rounded-full ring-4 ring-white"><Avatar profile={person} size="lg" /></div>
            <div className="flex gap-2">
              {isMe ? (
                <>
                  <ImagePicker label={t("Photo")} onPick={changeAvatar} />
                  <button className="btn-secondary" onClick={() => setEditing(!editing)}>{t("Edit profile")}</button>
                </>
              ) : (
                <>
                  {!blocked && <Link to={`/app/messages/${person.id}`} className="btn-primary"><Mail size={16} /> {t("Message")}</Link>}
                  <ContentMenu
                    request={webRequest}
                    person={{ id: person.id, name: displayName(person) }}
                    blocked={blocked}
                    onChange={() => { void loadBlocked(); void reload(); }}
                  />
                </>
              )}
            </div>
          </div>
          <div>
            <h1 className="text-2xl font-semibold">{displayName(person)}</h1>
            {person.bio && <p className="mt-1 whitespace-pre-wrap text-ink-600">{person.bio}</p>}
            {person.birthday && <p className="mt-1 flex items-center gap-1 text-sm text-ink-500"><Cake size={14} /> {t("Birthday: {0}", [birthdayText(person.birthday)])}</p>}
            {blocked && <p className="mt-2 text-sm text-ink-500">{t("You blocked this person, so their posts and messages are hidden from you.")}</p>}
          </div>
          {error && <p className="text-sm text-rose-600">{error}</p>}
          {editing && (
            <form onSubmit={save} className="space-y-2 border-t border-ink-100 pt-3">
              <div className="grid grid-cols-2 gap-2">
                <input className="input" placeholder={t("First name")} value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} />
                <input className="input" placeholder={t("Last name")} value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} />
              </div>
              <input className="input" placeholder={t("Display name (optional)")} value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
              <textarea className="input" placeholder={t("Bio")} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-ink-600">{t("Birthday (optional, no year)")}</span>
                <select className="input w-auto" aria-label={t("Birthday month")} value={born.month} onChange={(e) => setBorn({ ...born, month: e.target.value })}>
                  <option value="">{t("Month")}</option>
                  {monthNames.map((name, i) => <option key={name} value={String(i + 1).padStart(2, "0")}>{name}</option>)}
                </select>
                <select className="input w-auto" aria-label={t("Birthday day")} value={born.day} onChange={(e) => setBorn({ ...born, day: e.target.value })}>
                  <option value="">{t("Day")}</option>
                  {Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, "0")).map((d) => <option key={d} value={d}>{Number(d)}</option>)}
                </select>
              </div>
              <button className="btn-primary">{t("Save")}</button>
            </form>
          )}
        </div>
      </section>
      {posts?.map((p) => <PostCard key={p.id} post={p} onChange={reload} />)}
      <MorePosts hasMore={hasMore} loadMore={loadMore} count={posts?.length ?? 0} />
    </div>
  );
}
