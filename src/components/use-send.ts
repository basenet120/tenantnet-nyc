"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useI18n } from "./i18n-provider";

/**
 * Sends one change to a route, says how it went and reads the page again. `send` gives what
 * the route answered, or null when it refused.
 */
export function useSend() {
  const { t } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function send(path: string, method: "POST" | "PUT" | "DELETE", body: unknown, done: string): Promise<Record<string, unknown> | null> {
    setBusy(true);
    try {
      const response = await fetch(path, body === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const answer: Record<string, unknown> = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof answer.error === "string" ? answer.error : "");
      toast.success(done);
      router.refresh();
      return answer;
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("gov_error"));
      return null;
    } finally {
      setBusy(false);
    }
  }

  return { busy, send };
}
