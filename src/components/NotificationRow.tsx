import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { AtSign, Bot, Cake, CalendarDays, Flag, Heart, MapPin, MessageCircle, Reply, UserPlus } from "lucide-react";
import { timeAgo } from "../lib/format";
import { notificationText } from "../lib/notifications";
import { displayName, type Notification } from "../lib/types";
import Avatar from "./Avatar";
import { t } from "../lib/i18n";
import { rich } from "../lib/rich";

const ICON = { comment: MessageCircle, also_commented: MessageCircle, reply: Reply, mention: AtSign, like: Heart, joined: UserPlus, join_request: UserPlus, signed_up: UserPlus, report: Flag, event: CalendarDays, event_reminder: CalendarDays, birthday: Cake, ai_request: Bot, out: MapPin } as const;

/** One line in a notification list, on the website and in the app. */
export default function NotificationRow({ n, to, extra }: { n: Notification; to: string; extra?: ReactNode }) {
  const Icon = ICON[n.kind] ?? MessageCircle;
  return (
    <Link to={to} className={`flex gap-3 px-4 py-3 hover:bg-ink-50 ${n.read ? "" : "bg-primary-50/60"}`}>
      <div className="relative shrink-0">
        <Avatar profile={n.actor} />
        <span className="absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full bg-surface text-primary-700 shadow"><Icon size={12} /></span>
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <p>{rich(notificationText(n), [() => <span className="font-semibold">{displayName(n.actor)}</span>])}</p>
        {n.text && <p className="truncate text-ink-500">{n.text}</p>}
        <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-400">{extra}{extra && <span>·</span>}{timeAgo(n.created_at)}</p>
      </div>
      {!n.read && <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary-600" aria-label={t("New")} />}
    </Link>
  );
}
