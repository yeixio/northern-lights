import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { MapPin } from "lucide-react";
import { api } from "../lib/api";
import { locale, t } from "../lib/i18n";
import { useLive } from "../lib/live";
import { displayName, type Author } from "../lib/types";
import Avatar from "./Avatar";

interface Outing {
  user: Omit<Author, "email">;
  until: string;
  venue: string | null;
  circle: { id: string; name: string };
  mine: boolean;
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });

/**
 * "Out now": people in your circles who said from Proxa that they're out.
 * Each goes when they're back or their time runs out. Shows nothing when nobody is out.
 */
export default function OutNow() {
  const [list, setList] = useState<Outing[]>([]);
  const load = useCallback(() => {
    api.get<Outing[]>("/api/out").then(setList).catch(() => setList([]));
  }, []);
  useEffect(load, [load]);
  useLive("posts", load);
  // Drop anyone whose time ran out while the page is open.
  useEffect(() => {
    if (!list.length) return;
    const next = Math.min(...list.map((o) => Date.parse(o.until))) - Date.now();
    const timer = setTimeout(load, Math.max(1000, next + 1000));
    return () => clearTimeout(timer);
  }, [list, load]);

  if (!list.length) return null;
  return (
    <section className="card p-4" aria-label={t("Out now")}>
      <h2 className="mb-2 text-sm font-semibold text-ink-600">{t("Out now")}</h2>
      <ul className="space-y-2">
        {list.map((o) => (
          <li key={o.user.id} className="flex items-center gap-3 text-sm">
            <Link to={`/app/people/${o.user.id}`} className="shrink-0"><Avatar profile={{ ...o.user, email: "" }} size="sm" /></Link>
            <div className="min-w-0 flex-1">
              <p className="truncate">
                <Link to={`/app/people/${o.user.id}`} className="font-semibold hover:underline">{o.mine ? t("You") : displayName({ ...o.user, email: "" })}</Link>
                {" "}{t("out until {0}", [clock(o.until)])}
              </p>
              <p className="flex items-center gap-1 truncate text-xs text-ink-500">
                {o.venue && <><MapPin size={12} className="shrink-0" />{o.venue} · </>}
                {t("Told {0} from Proxa", [o.circle.name])}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
