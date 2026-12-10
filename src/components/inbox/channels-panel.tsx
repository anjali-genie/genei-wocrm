"use client";

import {
  AlarmClock,
  Archive,
  AtSign,
  Inbox,
  MessageCircle,
  MessageCircleQuestion,
  MessagesSquare,
  UserCheck,
  UserX,
  Zap,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { INBOX_CHANNELS, type InboxChannel } from "@/lib/inbox/channels";
import { INBOX_VIEWS, type InboxView } from "@/lib/inbox/inbox-filters";

const VIEW_ICONS: Record<InboxView, typeof Inbox> = {
  all: MessagesSquare,
  active: Zap,
  mine: UserCheck,
  unassigned: UserX,
  waiting: MessageCircleQuestion,
  expiring: AlarmClock,
  closed: Archive,
};

const ICONS = { all: Inbox, whatsapp: MessageCircle, instagram: AtSign } as const;

interface ChannelPickerProps {
  value: InboxChannel;
  onChange: (channel: InboxChannel) => void;
  unread: Record<InboxChannel, number>;
}

/** Left "Channels" column of the Inbox (wide screens), with the chat
 *  views (All chats, Assigned to me, …) under it, like WATI. */
export function ChannelsPanel({
  value,
  onChange,
  unread,
  view,
  onViewChange,
}: ChannelPickerProps & { view?: InboxView; onViewChange?: (view: InboxView) => void }) {
  const t = useTranslations("Inbox.channels");
  const tv = useTranslations("Inbox.views");
  return (
    <nav
      aria-label={t("title")}
      className="flex h-full w-52 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border bg-card p-3"
    >
      <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {t("title")}
      </p>
      {INBOX_CHANNELS.map((channel) => {
        const Icon = ICONS[channel];
        const active = value === channel;
        return (
          <button
            key={channel}
            type="button"
            onClick={() => onChange(channel)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-2 text-sm transition-colors",
              active
                ? "bg-primary/10 font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Icon
              className={cn(
                "size-4 shrink-0",
                channel === "instagram" && "text-pink-400",
                channel === "whatsapp" && "text-primary",
              )}
            />
            <span className="flex-1 text-left">{t(channel)}</span>
            {unread[channel] > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
                {unread[channel]}
              </span>
            )}
          </button>
        );
      })}

      {view && onViewChange && (
        <>
          <div className="my-2 border-t border-border" />
          {INBOX_VIEWS.map((v) => {
            const Icon = VIEW_ICONS[v];
            const active = view === v;
            return (
              <button
                key={v}
                type="button"
                onClick={() => onViewChange(v)}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                  active
                    ? "bg-primary/10 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="flex-1 truncate text-left">{tv(v)}</span>
              </button>
            );
          })}
        </>
      )}
    </nav>
  );
}

/** Compact pill row for narrower screens, shown inside the chat list. */
export function ChannelPills({ value, onChange, unread }: ChannelPickerProps) {
  const t = useTranslations("Inbox.channels");
  return (
    <div role="tablist" aria-label={t("title")} className="flex gap-1">
      {INBOX_CHANNELS.map((channel) => {
        const active = value === channel;
        return (
          <button
            key={channel}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(channel)}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors",
              active
                ? "border-primary/50 bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {t(channel)}
            {unread[channel] > 0 && (
              <span className="rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {unread[channel]}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
