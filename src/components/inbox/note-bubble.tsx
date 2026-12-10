"use client";

import { format } from "date-fns";
import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ThreadNote } from "@/lib/inbox/thread-notes";

/** A private team note inside the chat — the customer never sees it. */
export function NoteBubble({ note, authorName }: { note: ThreadNote; authorName: string }) {
  const t = useTranslations("Inbox.messageThread");
  return (
    <div className="flex justify-center px-2">
      <div className="w-full max-w-[85%] rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 sm:max-w-[70%]">
        <div className="mb-1 flex items-center gap-1.5 text-[10px] font-medium text-amber-400">
          <Lock className="h-3 w-3 flex-shrink-0" />
          <span className="truncate">{t("noteBy", { name: authorName })}</span>
        </div>
        <p className="whitespace-pre-wrap break-words text-sm text-foreground">{note.note_text}</p>
        <p className="mt-1 text-right text-[10px] text-muted-foreground">
          {format(new Date(note.created_at), "HH:mm")}
        </p>
      </div>
    </div>
  );
}
