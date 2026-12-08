"use client";

import { useEffect, useState } from "react";

export type SignupMode = "invite" | "domain" | "open";

/**
 * The deployment's sign-up mode (see migration 062), or `null` while
 * it loads. Pages use it to hide "Create account" from people without
 * an invite when sign-up is invite-only.
 */
export function useSignupMode(): SignupMode | null {
  const [mode, setMode] = useState<SignupMode | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/signup-mode")
      .then((res) => (res.ok ? res.json() : { mode: "open" }))
      .then((body: { mode?: SignupMode }) => {
        if (!cancelled) setMode(body.mode ?? "open");
      })
      .catch(() => {
        if (!cancelled) setMode("open");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return mode;
}
