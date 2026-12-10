"use client";

import { useState } from "react";
import { Loader2, RefreshCw, Sparkles, StickyNote, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

/**
 * "Generate AI summary" pill at the top of a chat (like WATI). Opens a
 * card with a few bullet points; the agent can save it as a team note.
 */
export function AiSummary({
  conversationId,
  onSaveAsNote,
}: {
  conversationId: string;
  onSaveAsNote?: (text: string) => Promise<boolean>;
}) {
  const t = useTranslations("Inbox.aiSummary");
  // Keyed by conversation so switching chats never shows the old summary.
  const [state, setState] = useState<{ conversationId: string; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const summary = state?.conversationId === conversationId ? state.text : null;

  const generate = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetch("/api/ai/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.code === "ai_not_configured" ? t("notConfigured") : (data.error ?? t("failed")));
        return;
      }
      const text = typeof data.summary === "string" ? data.summary.trim() : "";
      if (!text) {
        toast.error(t("failed"));
        return;
      }
      setState({ conversationId, text });
    } catch {
      toast.error(t("failed"));
    } finally {
      setLoading(false);
    }
  };

  const save = async () => {
    if (!summary || !onSaveAsNote || saving) return;
    setSaving(true);
    try {
      if (await onSaveAsNote(`${t("noteTitle")}\n${summary}`)) {
        toast.success(t("saved"));
        setState(null);
      }
    } finally {
      setSaving(false);
    }
  };

  if (!summary) {
    return (
      <div className="flex justify-center px-3 pt-2">
        <button
          type="button"
          onClick={() => void generate()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-card/90 px-3 py-1 text-xs font-medium text-primary shadow-sm backdrop-blur hover:bg-primary/10 disabled:opacity-60"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {loading ? t("generating") : t("generate")}
        </button>
      </div>
    );
  }

  return (
    <div className="px-3 pt-2">
      <div className="rounded-lg border border-primary/40 bg-card/95 p-3 shadow-sm backdrop-blur">
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-primary">
          <Sparkles className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="flex-1 truncate">{t("title")}</span>
          <button
            type="button"
            onClick={() => void generate()}
            disabled={loading}
            title={t("refresh")}
            aria-label={t("refresh")}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
          >
            <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
          </button>
          <button
            type="button"
            onClick={() => setState(null)}
            title={t("close")}
            aria-label={t("close")}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">
          {summary}
        </p>
        {onSaveAsNote && (
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-amber-400 hover:bg-amber-500/10 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <StickyNote className="h-3 w-3" />}
            {t("saveAsNote")}
          </button>
        )}
      </div>
    </div>
  );
}
