/**
 * Where tapping a notification should take you.
 *
 * Notifications store no link. Adding a column for one was weighed and turned
 * down for the reason NotificationList gives: if the schema step ever reported
 * success and applied nothing, every read of the bell would fail. Every
 * notification the app writes is recognisable from its type and the start of
 * its title, so the destination is worked out from those instead, which also
 * makes the ones already sitting in people's lists tappable.
 *
 * Titles are written by the app itself (db.ts, routers.ts, server/index.ts,
 * reconcile.ts); a member's name or a group name only ever appears after the
 * fixed prefix, so it cannot steer the match. Returns null for anything not
 * recognised, which stays a plain, untappable notice as before.
 */
export const CHAT_TITLE_PREFIX = "Message from ";

export function notificationLink(n: { type: string; title: string }): string | null {
  const t = n.title;

  // Chat. "Message from Nancy HARRISON", or "… in Sopranos" for a group.
  // Messages opens the matching conversation from these (see Messages.tsx).
  if (n.type === "general" && t.startsWith(CHAT_TITLE_PREFIX)) {
    const rest = t.slice(CHAT_TITLE_PREFIX.length);
    const at = rest.lastIndexOf(" in ");
    const params = new URLSearchParams();
    if (at > 0) {
      params.set("from", rest.slice(0, at));
      params.set("in", rest.slice(at + 4));
    } else {
      params.set("from", rest);
    }
    return `/messages?${params.toString()}`;
  }

  switch (n.type) {
    case "announcement": return "/announcements";
    case "library": {
      // "New music added: O Holy Night" opens the Library on that item.
      const prefix = "New music added: ";
      return t.startsWith(prefix)
        ? `/library?item=${encodeURIComponent(t.slice(prefix.length))}`
        : "/library";
    }
    case "document": return "/documents";
    case "event": return "/events";
    case "pass_low":
      // Admin alerts about someone else's pass go to Members; a member's own
      // "running low" or "fully used" goes to where they can buy more.
      return /^(Low Pass Alert|Pass Expired):/.test(t) ? "/members" : "/payments";
  }

  // "general": pass changes land on the dashboard, which shows the balance.
  if (/^(Pass updated|Pass Topped Up|Pass Activated)/.test(t) || t.includes("Free Session Granted")) return "/dashboard";
  if (t.startsWith("Live Stream")) return "/live-streams";
  return null;
}
