import { useCallback, useEffect, useState } from "react";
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
  comment: "commented on your post",
  also_commented: "also commented on a post you commented on",
  reply: "replied to your comment",
  mention: "mentioned you",
  like: "reacted to your post",
  joined: "accepted your invitation and joined",
  join_request: "asked to join and waits for your approval",
  event: "added an event",
  event_reminder: "has an event coming up that you said you'd join",
  birthday: "has a birthday today",
  report: "sent a report for admins to review",
};

/** "commented on your post", for the sentence after the person's name. */
export const notificationText = (n: Notification) => WHAT[n.kind] ?? "did something new";
