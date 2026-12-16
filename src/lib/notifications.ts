import { useCallback, useEffect, useState } from "react";
import { msg } from "./i18n";
import { api } from "./api";
import { useLive } from "./live";
import type { Notification, NotificationList } from "./types";

/** How many notifications the member hasn't seen, kept live. */
export function useUnreadNotifications() {
  const [unread, setUnread] = useState(0);
  const load = useCallback(() => {
    api.get<NotificationList>("/api/notifications").then((n) => setUnread(n.unread)).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useLive("notifications", load);
  return unread;
}

const WHAT: Record<Notification["kind"], string> = {
  comment: msg("<0/> commented on your post"),
  also_commented: msg("<0/> also commented on a post you commented on"),
  reply: msg("<0/> replied to your comment"),
  mention: msg("<0/> mentioned you"),
  like: msg("<0/> reacted to your post"),
  joined: msg("<0/> accepted your invitation and joined"),
  join_request: msg("<0/> asked to join and waits for your approval"),
  signed_up: msg("<0/> signed up from the public page"),
  event: msg("<0/> added an event"),
  event_reminder: msg("<0/> has an event coming up that you said you'd join"),
  birthday: msg("<0/> has a birthday today"),
  ai_request: msg("An AI assistant <0/> connected asks for your approval"),
  report: msg("<0/> sent a report for admins to review"),
  out: msg("<0/> is out and about. Say hi!"),
};

/** "<0/> commented on your post": the sentence, with the person's name where <0/> is. Show it with rich(). */
export const notificationText = (n: Notification) => WHAT[n.kind] ?? msg("<0/> did something new");
