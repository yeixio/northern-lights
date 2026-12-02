import { useState } from "react";
import { displayName, type Circle, type Profile } from "../lib/types";
import Avatar from "./Avatar";
import type { Request } from "./ContentMenu";
import { Modal } from "./ui";
import { t, tn } from "../lib/i18n";

/**
 * Makes a circle (no `circle`) or shows one: who is in it, and for the person
 * who made it, its name and members. `request` talks to the circle's site.
 */
export default function CircleModal({ circle, people, me, request, onClose, onDone }: {
  circle?: Circle;
  people: Profile[];
  me: Pick<Profile, "id">;
  request: Request;
  onClose: () => void;
  /** Called after a change: with the circle's id, or null when it is gone for this member. */
  onDone: (circleId: string | null) => void;
}) {
  const [name, setName] = useState(circle?.name ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const members = circle ? people.filter((p) => circle.member_ids.includes(p.id)) : [];
  const others = people.filter((p) => p.id !== me.id && p.is_active !== false && !circle?.member_ids.includes(p.id));
  const mine = !circle || !circle.created_by || circle.created_by === me.id;
  const base = circle ? `/api/circles/${circle.id}` : "/api/circles";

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
  const choose = (
    <div className="max-h-56 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
      {others.length === 0 && <p className="p-3 text-sm text-ink-500">{t("Everyone is already in it.")}</p>}
      {others.map((p) => (
        <label key={p.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-ink-50">
          <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
          <Avatar profile={p} size="sm" />
          <span className="min-w-0 flex-1 truncate text-sm">{displayName(p)}</span>
        </label>
      ))}
    </div>
  );

  if (!circle) {
    return (
      <Modal title={t("New circle")} onClose={onClose}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => ((await request("POST", base, { name, member_ids: picked })) as { id: string }).id);
          }}
        >
          <p className="text-sm text-ink-500">{t("A circle is a few of the members, like close family or a committee. A post for a circle is seen only by the people in it.")}</p>
          <input className="input" autoFocus placeholder={t("Name, like “Close family”")} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <p className="text-sm text-ink-500">{t("Who is in it?")}</p>
          {choose}
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>{t("Cancel")}</button>
            <button className="btn-primary" disabled={busy || !name.trim() || picked.length === 0}>{t("Make circle")}</button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <Modal title={mine ? t("Circle") : circle.name} onClose={onClose}>
      <div className="space-y-4">
        {mine && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await request("PATCH", base, { name });
                return circle.id;
              });
            }}
          >
            <input className="input" aria-label={t("Circle name")} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="btn-secondary" disabled={busy || !name.trim() || name.trim() === circle.name}>{t("Rename")}</button>
          </form>
        )}

        <div>
          <p className="mb-1 text-sm font-medium">{tn(members.length, "1 person", "{n} people")}</p>
          <div className="max-h-48 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
            {members.map((p) => (
              <div key={p.id} className="flex items-center gap-3 px-3 py-2">
                <Avatar profile={p} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {displayName(p)}{p.id === me.id ? ` (${t("you")})` : ""}{p.id === circle.created_by && p.id !== me.id ? ` (${t("made it")})` : ""}
                </span>
                {mine && p.id !== me.id && (
                  <button
                    className="text-sm text-ink-500 hover:text-rose-600"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      await request("DELETE", `${base}/members/${p.id}`);
                      return circle.id;
                    })}
                  >
                    {t("Remove")}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {mine && others.length > 0 && (
          <div>
            <p className="mb-1 text-sm font-medium">{t("Add people")}</p>
            {choose}
            <p className="mt-1 text-xs text-ink-500">{t("People you add also see what was already posted to this circle.")}</p>
            <button
              className="btn-secondary mt-2"
              disabled={busy || picked.length === 0}
              onClick={() => void run(async () => {
                await request("POST", `${base}/members`, { member_ids: picked });
                setPicked([]);
                return circle.id;
              })}
            >
              {t("Add to circle")}
            </button>
          </div>
        )}

        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="flex flex-wrap justify-between gap-2 border-t border-ink-100 pt-4">
          <button
            className="btn-secondary"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(t("Leave “{0}”? You won't see its posts any more.", [circle.name]))) return;
              void run(async () => {
                await request("DELETE", `${base}/members/${me.id}`);
                return null;
              });
            }}
          >
            {t("Leave circle")}
          </button>
          {mine && (
            <button
              className="btn-danger"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(t("Remove “{0}” and everything posted to it? This can't be undone.", [circle.name]))) return;
                void run(async () => {
                  await request("DELETE", base);
                  return null;
                });
              }}
            >
              {t("Remove circle and its posts")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
