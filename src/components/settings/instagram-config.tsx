"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AtSign, CheckCircle2, Copy, Loader2, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";

import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SettingsPanelHead } from "./settings-panel-head";
import { InstagramAutoReplies } from "./instagram-auto-replies";
import { InstagramIceBreakers } from "./instagram-ice-breakers";

interface Status {
  connected: boolean;
  config: {
    ig_user_id: string;
    username: string | null;
    connected_at: string | null;
    token_expires_at: string | null;
    ice_breakers?: Array<{ question: string; answer?: string | null }> | null;
  } | null;
  webhook_ready: boolean;
  migration_missing?: boolean;
}

export function InstagramConfig() {
  const t = useTranslations("Settings.instagram");
  const { canEditSettings } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [origin, setOrigin] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/instagram/config", { cache: "no-store" });
    const json = await res.json().catch(() => null);
    if (res.ok && json) setStatus(json as Status);
  }, []);

  useEffect(() => {
    setOrigin(window.location.origin);
    void load();
  }, [load]);

  async function handleSave() {
    if (!token.trim()) return;
    setSaving(true);
    try {
      const res = await fetch("/api/instagram/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: token.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? t("saveFailed"));
        return;
      }
      setToken("");
      toast.success(t("connectedToast", { username: json.username ?? json.ig_user_id }));
      if (json.subscribe_error) {
        toast.warning(t("subscribeWarning", { error: json.subscribe_error }));
      }
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function handleDisconnect() {
    if (!window.confirm(t("disconnectConfirm"))) return;
    setRemoving(true);
    try {
      const res = await fetch("/api/instagram/config", { method: "DELETE" });
      if (!res.ok) {
        toast.error(t("saveFailed"));
        return;
      }
      toast.success(t("disconnectedToast"));
      await load();
    } finally {
      setRemoving(false);
    }
  }

  const webhookUrl = `${origin}/api/instagram/webhook`;
  const cfg = status?.config;

  return (
    <section className="max-w-2xl space-y-4 animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />

      {status?.migration_missing && (
        <p className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-400">
          {t("migrationMissing")}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <AtSign className="size-4 text-primary" />
            {t("accountTitle")}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t("accountDesc")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {status === null ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : status.connected && cfg ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
              <div className="flex items-center gap-2 text-sm">
                <CheckCircle2 className="size-4 text-primary" />
                <span className="font-medium text-foreground">
                  {cfg.username ? `@${cfg.username}` : cfg.ig_user_id}
                </span>
                {cfg.token_expires_at && (
                  <span className="text-xs text-muted-foreground">
                    {t("tokenExpires", {
                      date: new Date(cfg.token_expires_at).toLocaleDateString(),
                    })}
                  </span>
                )}
              </div>
              {canEditSettings && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDisconnect}
                  disabled={removing}
                >
                  {removing ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Unplug className="size-4" />
                  )}
                  {t("disconnect")}
                </Button>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("notConnected")}</p>
          )}

          {canEditSettings && (
            <div className="space-y-2">
              <Label htmlFor="ig-token">
                {status?.connected ? t("replaceToken") : t("tokenLabel")}
              </Label>
              <div className="flex gap-2">
                <Input
                  id="ig-token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={t("tokenPlaceholder")}
                />
                <Button onClick={handleSave} disabled={saving || !token.trim()}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {t("save")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t("tokenHelp")}</p>
            </div>
          )}
        </CardContent>
      </Card>

      {status?.connected && cfg && (
        <>
          <InstagramAutoReplies canEdit={canEditSettings} />
          <InstagramIceBreakers
            key={cfg.ig_user_id}
            initial={cfg.ice_breakers ?? []}
            canEdit={canEditSettings}
          />
        </>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">{t("webhookTitle")}</CardTitle>
          <CardDescription className="text-muted-foreground">
            {t("webhookDescAll")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label>{t("callbackUrl")}</Label>
            <div className="flex gap-2">
              <Input readOnly value={webhookUrl} />
              <Button
                variant="outline"
                size="icon"
                aria-label={t("copy")}
                onClick={() => {
                  void navigator.clipboard.writeText(webhookUrl);
                  toast.success(t("copied"));
                }}
              >
                <Copy className="size-4" />
              </Button>
            </div>
          </div>
          <p className="text-muted-foreground">{t("verifyTokenHelp")}</p>
          {status && !status.webhook_ready && (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-amber-400">
              {t("webhookNotReady")}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
