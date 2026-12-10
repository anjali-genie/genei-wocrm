"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, MessageCircle, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type Kind = "comment" | "story_mention" | "story_reply";

interface Rule {
  id: string;
  kind: Kind;
  name: string;
  keywords: string[];
  media_id: string | null;
  dm_text: string;
  public_reply_text: string | null;
  enabled: boolean;
  fired_count: number;
}

interface LogRow {
  dedupe_key: string;
  ig_username: string | null;
  comment_text: string | null;
  status: "pending" | "sent" | "failed";
  error: string | null;
  created_at: string;
}

interface Media {
  id: string;
  caption: string;
  type: string;
  permalink: string | null;
  timestamp: string | null;
}

interface Draft {
  id?: string;
  name: string;
  keywords: string;
  media_id: string;
  dm_text: string;
  public_reply_text: string;
  enabled: boolean;
}

const EMPTY_DRAFT: Draft = {
  name: "",
  keywords: "",
  media_id: "",
  dm_text: "",
  public_reply_text: "",
  enabled: true,
};

async function api(method: string, body?: unknown, query = "") {
  const res = await fetch(`/api/instagram/auto-replies${query}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

export function InstagramAutoReplies({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("Settings.instagram.autoReplies");
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [log, setLog] = useState<LogRow[]>([]);
  const [media, setMedia] = useState<Media[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const json = await api("GET");
      setRules(json.rules as Rule[]);
      setLog(json.log as LogRow[]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setRules([]);
    }
  }, []);

  useEffect(() => {
    void load();
    void fetch("/api/instagram/media")
      .then((r) => r.json())
      .then((j) => setMedia((j.media as Media[]) ?? []))
      .catch(() => setMedia([]));
  }, [load]);

  const commentRules = useMemo(() => (rules ?? []).filter((r) => r.kind === "comment"), [rules]);
  const mediaLabel = useCallback(
    (id: string | null) => {
      if (!id) return t("allPosts");
      const m = media.find((x) => x.id === id);
      return m ? `${m.type || "post"}: ${m.caption || m.id}` : t("onePost", { id });
    },
    [media, t],
  );

  async function saveDraft() {
    if (!draft) return;
    setSaving(true);
    try {
      const payload = {
        kind: "comment",
        name: draft.name,
        keywords: draft.keywords,
        media_id: draft.media_id || null,
        dm_text: draft.dm_text,
        public_reply_text: draft.public_reply_text,
        enabled: draft.enabled,
      };
      if (draft.id) await api("PATCH", { id: draft.id, ...payload });
      else await api("POST", payload);
      toast.success(t("saved"));
      setDraft(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(rule: Rule, enabled: boolean) {
    try {
      await api("PATCH", { id: rule.id, enabled });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function remove(rule: Rule) {
    if (!window.confirm(t("deleteConfirm"))) return;
    try {
      await api("DELETE", undefined, `?id=${encodeURIComponent(rule.id)}`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      {/* ---------- Comment → DM ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <MessageCircle className="size-4 text-primary" />
            {t("commentTitle")}
          </CardTitle>
          <CardDescription className="text-muted-foreground">{t("commentDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {rules === null ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : commentRules.length === 0 && !draft ? (
            <p className="text-sm text-muted-foreground">{t("noRules")}</p>
          ) : null}

          {commentRules.map((rule) => (
            <div key={rule.id} className="space-y-1 rounded-md border border-border p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {rule.name || t("untitled")}
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t("sentCount", { count: rule.fired_count })}
                  </span>
                  <Switch
                    checked={rule.enabled}
                    disabled={!canEdit}
                    onCheckedChange={(v: boolean) => void toggle(rule, v)}
                    aria-label={t("enabled")}
                  />
                  {canEdit && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("edit")}
                        onClick={() =>
                          setDraft({
                            id: rule.id,
                            name: rule.name,
                            keywords: rule.keywords.join(", "),
                            media_id: rule.media_id ?? "",
                            dm_text: rule.dm_text,
                            public_reply_text: rule.public_reply_text ?? "",
                            enabled: rule.enabled,
                          })
                        }
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("delete")}
                        onClick={() => void remove(rule)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {mediaLabel(rule.media_id)} ·{" "}
                {rule.keywords.length
                  ? t("whenContains", { keywords: rule.keywords.join(", ") })
                  : t("anyComment")}
              </p>
              <p className="whitespace-pre-wrap text-xs text-foreground/80">💬 {rule.dm_text}</p>
            </div>
          ))}

          {draft && (
            <div className="space-y-3 rounded-md border border-primary/40 p-3">
              <div className="space-y-1">
                <Label htmlFor="ig-rule-name">{t("name")}</Label>
                <Input
                  id="ig-rule-name"
                  value={draft.name}
                  placeholder={t("namePlaceholder")}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ig-rule-post">{t("post")}</Label>
                <select
                  id="ig-rule-post"
                  className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm text-foreground"
                  value={draft.media_id}
                  onChange={(e) => setDraft({ ...draft, media_id: e.target.value })}
                >
                  <option value="">{t("allPosts")}</option>
                  {media.map((m) => (
                    <option key={m.id} value={m.id}>
                      {(m.type || "post").toUpperCase()} · {m.caption || m.id}
                    </option>
                  ))}
                  {draft.media_id && !media.some((m) => m.id === draft.media_id) && (
                    <option value={draft.media_id}>{t("onePost", { id: draft.media_id })}</option>
                  )}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ig-rule-keywords">{t("keywords")}</Label>
                <Input
                  id="ig-rule-keywords"
                  value={draft.keywords}
                  placeholder={t("keywordsPlaceholder")}
                  onChange={(e) => setDraft({ ...draft, keywords: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">{t("keywordsHelp")}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ig-rule-dm">{t("dmText")}</Label>
                <Textarea
                  id="ig-rule-dm"
                  rows={4}
                  value={draft.dm_text}
                  placeholder={t("dmPlaceholder")}
                  onChange={(e) => setDraft({ ...draft, dm_text: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">{t("variablesHelp")}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ig-rule-public">{t("publicReply")}</Label>
                <Input
                  id="ig-rule-public"
                  value={draft.public_reply_text}
                  placeholder={t("publicReplyPlaceholder")}
                  onChange={(e) => setDraft({ ...draft, public_reply_text: e.target.value })}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setDraft(null)} disabled={saving}>
                  {t("cancel")}
                </Button>
                <Button onClick={() => void saveDraft()} disabled={saving || !draft.dm_text.trim()}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {t("save")}
                </Button>
              </div>
            </div>
          )}

          {canEdit && !draft && (
            <Button variant="outline" size="sm" onClick={() => setDraft({ ...EMPTY_DRAFT })}>
              <Plus className="size-4" />
              {t("addRule")}
            </Button>
          )}
        </CardContent>
      </Card>

      {/* ---------- Story mention / story reply ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Sparkles className="size-4 text-primary" />
            {t("storyTitle")}
          </CardTitle>
          <CardDescription className="text-muted-foreground">{t("storyDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(["story_mention", "story_reply"] as const).map((kind) => (
            <StoryRuleEditor
              key={kind}
              kind={kind}
              rule={(rules ?? []).find((r) => r.kind === kind) ?? null}
              canEdit={canEdit}
              onChanged={load}
            />
          ))}
        </CardContent>
      </Card>

      {/* ---------- Recent activity ---------- */}
      {log.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t("activityTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {log.map((row) => (
              <div key={row.dedupe_key} className="flex items-start justify-between gap-3">
                <span className="text-foreground">
                  {row.dedupe_key.startsWith("comment:") ? "💬" : "📸"}{" "}
                  {row.ig_username ? `@${row.ig_username}` : t("someone")}
                  {row.comment_text ? ` — “${row.comment_text}”` : ""}
                </span>
                <span
                  className={
                    row.status === "sent"
                      ? "shrink-0 text-primary"
                      : row.status === "failed"
                        ? "shrink-0 text-red-400"
                        : "shrink-0 text-muted-foreground"
                  }
                  title={row.error ?? undefined}
                >
                  {t(`status.${row.status}`)} · {new Date(row.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </>
  );
}

function StoryRuleEditor({
  kind,
  rule,
  canEdit,
  onChanged,
}: {
  kind: "story_mention" | "story_reply";
  rule: Rule | null;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations("Settings.instagram.autoReplies");
  const [text, setText] = useState(rule?.dm_text ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setText(rule?.dm_text ?? "");
  }, [rule?.dm_text]);

  async function save(enabled: boolean) {
    if (!text.trim()) {
      toast.error(t("writeMessageFirst"));
      return;
    }
    setSaving(true);
    try {
      if (rule) await api("PATCH", { id: rule.id, dm_text: text, enabled });
      else await api("POST", { kind, name: t(`${kind}.label`), dm_text: text, enabled });
      toast.success(t("saved"));
      await onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">{t(`${kind}.label`)}</p>
          <p className="text-xs text-muted-foreground">{t(`${kind}.help`)}</p>
        </div>
        <Switch
          checked={rule?.enabled ?? false}
          disabled={!canEdit || saving}
          onCheckedChange={(v: boolean) => void save(v)}
          aria-label={t("enabled")}
        />
      </div>
      <Textarea
        rows={3}
        value={text}
        disabled={!canEdit}
        placeholder={t(`${kind}.placeholder`)}
        onChange={(e) => setText(e.target.value)}
      />
      {canEdit && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {rule ? t("sentCount", { count: rule.fired_count }) : ""}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={saving || !text.trim() || text === (rule?.dm_text ?? "")}
            onClick={() => void save(rule?.enabled ?? true)}
          >
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t("save")}
          </Button>
        </div>
      )}
    </div>
  );
}
