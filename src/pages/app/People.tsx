import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { displayName, type Profile } from "../../lib/types";
import Avatar from "../../components/Avatar";

export default function People() {
  const [people, setPeople] = useState<Profile[]>([]);
  const [q, setQ] = useState("");
  const [blocked, setBlocked] = useState<Profile[]>([]);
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
        <h1 className="text-2xl font-semibold">People</h1>
        <input className="input max-w-xs" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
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
      {blocked.length > 0 && (
        <section className="space-y-2 pt-6">
          <h2 className="text-lg font-semibold">People you blocked</h2>
          <p className="text-sm text-ink-500">Their posts, comments and messages are hidden from you, and they can't message you.</p>
          <div className="card divide-y divide-ink-100">
            {blocked.map((p) => (
              <div key={p.id} className="flex items-center gap-3 p-3">
                <Avatar profile={p} size="sm" />
                <span className="min-w-0 flex-1 truncate font-medium">{displayName(p)}</span>
                <button className="btn-secondary" onClick={() => unblock(p)}>Unblock</button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
