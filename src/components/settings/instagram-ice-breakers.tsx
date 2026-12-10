"use client";

import { useState } from "react";
import { toast } from "sonner";
import { HelpCircle, Loader2, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface IceBreaker {
  question: string;
  answer?: string | null;
}

const MAX = 4;

export function InstagramIceBreakers({
  initial,
  canEdit,
}: {
  initial: IceBreaker[];
  canEdit: boolean;
}) {
  const t = useTranslations("Settings.instagram.iceBreakers");
  const [items, setItems] = useState<IceBreaker[]>(initial);
  const [saving, setSaving] = useState(false);

  function update(index: number, patch: Partial<IceBreaker>) {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/instagram/ice-breakers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ice_breakers: items }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? t("saveFailed"));
        return;
      }
      setItems(json.ice_breakers as IceBreaker[]);
      toast.success(t("saved"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <HelpCircle className="size-4 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {items.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
        {items.map((item, index) => (
          <div key={index} className="space-y-2 rounded-md border border-border p-3">
            <div className="flex gap-2">
              <Input
                value={item.question}
                maxLength={80}
                disabled={!canEdit}
                placeholder={t("questionPlaceholder")}
                onChange={(e) => update(index, { question: e.target.value })}
              />
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("remove")}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
            <Textarea
              rows={2}
              value={item.answer ?? ""}
              disabled={!canEdit}
              placeholder={t("answerPlaceholder")}
              onChange={(e) => update(index, { answer: e.target.value })}
            />
          </div>
        ))}
        {canEdit && (
          <div className="flex items-center justify-between">
            <Button
              variant="outline"
              size="sm"
              disabled={items.length >= MAX}
              onClick={() => setItems((prev) => [...prev, { question: "", answer: "" }])}
            >
              <Plus className="size-4" />
              {t("add", { max: MAX })}
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {t("save")}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t("help")}</p>
      </CardContent>
    </Card>
  );
}
