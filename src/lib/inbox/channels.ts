import type { Conversation } from "@/types";

/** Which channel the Inbox is showing — like WATI's Team Inbox "Channels". */
export type InboxChannel = "all" | "whatsapp" | "instagram";

export const INBOX_CHANNELS: readonly InboxChannel[] = ["all", "whatsapp", "instagram"];

/** Rows from before migration 066 have no channel: they are WhatsApp. */
export function conversationChannel(c: Pick<Conversation, "channel">): Exclude<InboxChannel, "all"> {
  return c.channel === "instagram" ? "instagram" : "whatsapp";
}

export function filterByChannel<T extends Pick<Conversation, "channel">>(
  conversations: T[],
  channel: InboxChannel,
): T[] {
  if (channel === "all") return conversations;
  return conversations.filter((c) => conversationChannel(c) === channel);
}

/** Chats with unread messages, per channel (the badge next to each channel). */
export function unreadChatsByChannel(
  conversations: Pick<Conversation, "channel" | "unread_count">[],
): Record<InboxChannel, number> {
  const counts: Record<InboxChannel, number> = { all: 0, whatsapp: 0, instagram: 0 };
  for (const c of conversations) {
    if (!(c.unread_count > 0)) continue;
    counts.all += 1;
    counts[conversationChannel(c)] += 1;
  }
  return counts;
}

export function parseInboxChannel(value: string | null | undefined): InboxChannel {
  return value === "whatsapp" || value === "instagram" ? value : "all";
}
