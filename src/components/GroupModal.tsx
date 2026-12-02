import { useState, type ReactNode } from "react";
import { displayName, type ChatGroup, type Profile } from "../lib/types";
import Avatar from "./Avatar";
import type { Request } from "./ContentMenu";
import { Modal } from "./ui";
import { t, tn } from "../lib/i18n";

/**
 * Starts a group chat (no `group`) or manages one: its name, who is in it,
 * and leaving. `people` is everyone on the site; `request` talks to that site.
 */
export default function GroupModal({ group, people, me, request, onClose, onDone, header }: {
  group?: ChatGroup;
  people: Profile[];
  me: Pick<Profile, "id" | "is_admin">;
  request: Request;
  onClose: () => void;
  /** Called after a change: with the group's id, or null when the member left it. */
  onDone: (groupId: string | null) => void;
  /** Shown above the name of a new group; the app uses it to ask which site. */
  header?: ReactNode;
}) {
  const [title, setTitle] = useState(group?.title ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const members = group ? people.filter((p) => group.member_ids.includes(p.id)) : [];
  const others = people.filter((p) => p.id !== me.id && p.is_active !== false && !group?.member_ids.includes(p.id));
  const canRemove = group ? group.created_by === me.id || me.is_admin : false;

  async function run(work: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    try {
      onDone(await work());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const base = group ? `/api/groups/${group.id}` : "/api/groups";

  const choose = (
    <div className="max-h-56 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
      {others.length === 0 && <p className="p-3 text-sm text-ink-500">{t("Everyone is already here.")}</p>}
      {others.map((p) => (
        <label key={p.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-ink-50">
          <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
          <Avatar profile={p} size="sm" />
          <span className="min-w-0 flex-1 truncate text-sm">{displayName(p)}</span>
        </label>
      ))}
    </div>
  );

  if (!group) {
    return (
      <Modal title={t("New group")} onClose={onClose}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => ((await request("POST", base, { title, member_ids: picked })) as { id: string }).id);
          }}
        >
          {header}
          <input className="input" autoFocus placeholder={t("Group name, like “Summer trip”")} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          <p className="text-sm text-ink-500">{t("Who is in it?")}</p>
          {choose}
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>{t("Cancel")}</button>
            <button className="btn-primary" disabled={busy || !title.trim() || picked.length === 0}>{t("Start group")}</button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <Modal title={t("Group")} onClose={onClose}>
      <div className="space-y-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await request("PATCH", base, { title });
              return group.id;
            });
          }}
        >
          <input className="input" aria-label={t("Group name")} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn-secondary" disabled={busy || !title.trim() || title.trim() === group.title}>{t("Rename")}</button>
        </form>

        <div>
          <p className="mb-1 text-sm font-medium">{tn(members.length, "1 person", "{n} people")}</p>
          <div className="max-h-48 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
            {members.map((p) => (
              <div key={p.id} className="flex items-center gap-3 px-3 py-2">
                <Avatar profile={p} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm">{displayName(p)}{p.id === me.id ? ` (${t("you")})` : ""}</span>
                {canRemove && p.id !== me.id && (
                  <button
                    className="text-sm text-ink-500 hover:text-rose-600"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      await request("DELETE", `${base}/members/${p.id}`);
                      return group.id;
                    })}
                  >
                    {t("Remove")}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {others.length > 0 && (
          <div>
            <p className="mb-1 text-sm font-medium">{t("Add people")}</p>
            {choose}
            <p className="mt-1 text-xs text-ink-500">{t("People you add see what is written from then on.")}</p>
            <button
              className="btn-secondary mt-2"
              disabled={busy || picked.length === 0}
              onClick={() => void run(async () => {
                await request("POST", `${base}/members`, { user_ids: picked });
                setPicked([]);
                return group.id;
              })}
            >
              {t("Add to group")}
            </button>
          </div>
        )}

        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="flex justify-between gap-2 border-t border-ink-100 pt-4">
          <button
            className="btn-ghost text-rose-600"
            disabled={busy}
            onClick={() => void run(async () => {
              await request("DELETE", `${base}/members/${me.id}`);
              return null;
            })}
          >
            {t("Leave group")}
          </button>
          <button className="btn-secondary" onClick={onClose}>{t("Done")}</button>
        </div>
      </div>
    </Modal>
  );
}
