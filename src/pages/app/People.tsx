import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { displayName, type Circle, type Profile } from "../../lib/types";
import { Plus, Users } from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import { useCircles } from "../../lib/circles";
import CircleModal from "../../components/CircleModal";
import { webRequest } from "../../components/ContentMenu";
import Avatar from "../../components/Avatar";
import { t, tn } from "../../lib/i18n";

export default function People() {
  const [people, setPeople] = useState<Profile[]>([]);
  const [q, setQ] = useState("");
  const [blocked, setBlocked] = useState<Profile[]>([]);
  const { user } = useAuth();
  const { circles, reload: reloadCircles } = useCircles();
  // "new" while making a circle, or the circle being looked at.
  const [open, setOpen] = useState<Circle | "new" | null>(null);
  const openNow = open && open !== "new" ? circles.find((c) => c.id === open.id) ?? open : open;
  const loadBlocked = () => api.get<Profile[]>("/api/blocks").then(setBlocked);
  useEffect(() => {
    api.get<Profile[]>("/api/people").then(setPeople);
    void loadBlocked();
  }, []);

  async function unblock(p: Profile) {
    await api.del(`/api/people/${p.id}/block`);
    await loadBlocked();
  }

  const shown = people.filter((p) => displayName(p).toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t("People")}</h1>
        <input className="input max-w-xs" placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((p) => (
          <Link key={p.id} to={`/app/people/${p.id}`} className="card flex items-center gap-3 p-4 hover:border-primary-300">
            <Avatar profile={p} />
            <div className="min-w-0">
              <div className="truncate font-medium">{displayName(p)}</div>
              {p.bio && <div className="truncate text-sm text-ink-500">{p.bio}</div>}
            </div>
          </Link>
        ))}
      </div>
      <section className="space-y-2 pt-6">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold">{t("Circles")}</h2>
          <button className="btn-secondary" onClick={() => setOpen("new")}><Plus size={16} /> {t("New circle")}</button>
        </div>
        <p className="text-sm text-ink-500">{t("A circle is a few of the members, like close family or a committee. When you post, you can choose a circle so only its people see the post.")}</p>
        {circles.length > 0 && (
          <div className="card divide-y divide-ink-100">
            {circles.map((c) => (
              <div key={c.id} className="flex items-center gap-3 p-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-100 text-primary-700"><Users size={16} /></span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{c.name}</div>
                  <div className="text-sm text-ink-500">{tn(c.member_ids.length, "1 person", "{n} people")}</div>
                </div>
                <Link className="btn-secondary" to={`/app?circle=${c.id}`}>{t("Posts")}</Link>
                <button className="btn-secondary" onClick={() => setOpen(c)}>{!c.created_by || c.created_by === user?.id ? t("Manage") : t("People")}</button>
              </div>
            ))}
          </div>
        )}
      </section>
      {openNow && user && (
        <CircleModal
          circle={openNow === "new" ? undefined : openNow}
          people={people}
          me={user}
          request={webRequest}
          onClose={() => setOpen(null)}
          onDone={(id) => {
            void reloadCircles();
            if (!id || openNow === "new") setOpen(null);
          }}
        />
      )}
      {blocked.length > 0 && (
        <section className="space-y-2 pt-6">
          <h2 className="text-lg font-semibold">{t("People you blocked")}</h2>
          <p className="text-sm text-ink-500">{t("Their posts, comments and messages are hidden from you, and they can't message you.")}</p>
          <div className="card divide-y divide-ink-100">
            {blocked.map((p) => (
              <div key={p.id} className="flex items-center gap-3 p-3">
                <Avatar profile={p} size="sm" />
                <span className="min-w-0 flex-1 truncate font-medium">{displayName(p)}</span>
                <button className="btn-secondary" onClick={() => unblock(p)}>{t("Unblock")}</button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
