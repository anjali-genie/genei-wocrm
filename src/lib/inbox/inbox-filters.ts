import type { Conversation, ConversationStatus } from "@/types";

export const INBOX_FILTERS = [
  "all",
  "active",
  "mine",
  "unread",
  "waiting",
  "unassigned",
  "expiring",
  "open",
  "pending",
  "closed",
] as const;

export type InboxFilter = (typeof INBOX_FILTERS)[number];

const WINDOW_MS = 24 * 60 * 60 * 1000;
const EXPIRING_WITHIN_MS = 2 * 60 * 60 * 1000;

export function parseInboxFilter(raw: string | null | undefined): InboxFilter {
  return (INBOX_FILTERS as readonly string[]).includes(raw ?? "")
    ? (raw as InboxFilter)
    : "all";
}

export function isAwaitingReply(c: Conversation): boolean {
  if (c.status === "closed" || !c.last_inbound_at) return false;
  if (!c.last_reply_at) return true;
  return new Date(c.last_reply_at).getTime() < new Date(c.last_inbound_at).getTime();
}

export function isWindowClosing(c: Conversation, now: number): boolean {
  if (!isAwaitingReply(c) || !c.last_inbound_at) return false;
  const closesAt = new Date(c.last_inbound_at).getTime() + WINDOW_MS;
  return closesAt > now && closesAt - now <= EXPIRING_WITHIN_MS;
}

function byOldestInbound(a: Conversation, b: Conversation): number {
  return (a.last_inbound_at ?? "").localeCompare(b.last_inbound_at ?? "");
}

export function applyInboxFilter(
  conversations: Conversation[],
  filter: InboxFilter,
  now: number,
  /** The signed-in user's id, for "Assigned to me". */
  currentUserId?: string | null,
): Conversation[] {
  switch (filter) {
    case "all":
      return conversations;
    case "active":
      // WATI's "Active chats": the customer wrote within the last 24h,
      // so a free-form reply is still allowed.
      return conversations.filter(
        (c) =>
          c.status !== "closed" &&
          !!c.last_inbound_at &&
          now - new Date(c.last_inbound_at).getTime() < WINDOW_MS,
      );
    case "mine":
      // Like WATI's "Assigned to me": my chats that are still being worked on.
      return currentUserId
        ? conversations.filter((c) => c.assigned_agent_id === currentUserId && c.status !== "closed")
        : [];
    case "unread":
      return conversations.filter((c) => c.unread_count > 0);
    case "waiting":
      return conversations.filter(isAwaitingReply).sort(byOldestInbound);
    case "expiring":
      return conversations.filter((c) => isWindowClosing(c, now)).sort(byOldestInbound);
    case "unassigned":
      return conversations.filter((c) => c.status === "open" && !c.assigned_agent_id);
    default:
      return conversations.filter((c) => c.status === (filter as ConversationStatus));
  }
}

// ------------------------------------------------------------------
// WATI-style layout: a "view" (left list under Channels) combined with
// a quick "chip" (row above the chats). Both use applyInboxFilter.
// ------------------------------------------------------------------

export const INBOX_VIEWS = ["all", "active", "mine", "unassigned", "waiting", "expiring", "closed"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

export const INBOX_CHIPS = ["all", "open", "unread", "waiting", "pending"] as const;
export type InboxChip = (typeof INBOX_CHIPS)[number];

/** `?filter=` from old links/bookmarks → the view + chip it means. */
export function parseInboxSelection(raw: string | null | undefined): { view: InboxView; chip: InboxChip } {
  const f = parseInboxFilter(raw);
  if ((INBOX_VIEWS as readonly string[]).includes(f)) return { view: f as InboxView, chip: "all" };
  if ((INBOX_CHIPS as readonly string[]).includes(f)) return { view: "all", chip: f as InboxChip };
  return { view: "all", chip: "all" };
}

/** The view, then the chip on top of it. */
export function applyViewAndChip(
  conversations: Conversation[],
  view: InboxView,
  chip: InboxChip,
  now: number,
  currentUserId?: string | null,
): Conversation[] {
  return applyInboxFilter(applyInboxFilter(conversations, view, now, currentUserId), chip, now, currentUserId);
}

/** "12 chats · 3 unread" numbers for the list header. */
export function countChats(conversations: Conversation[]): { total: number; unread: number } {
  return {
    total: conversations.length,
    unread: conversations.filter((c) => c.unread_count > 0).length,
  };
}
