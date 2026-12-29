"use client";

import { useState, FormEvent } from "react";
import { toast } from "sonner";
import { ACCOUNT_LIMITS } from "@/lib/account-input";
import { useI18n } from "./i18n-provider";

/**
 * Invites a management rep to the building the admin is in. The building admin page shows
 * it to a tenant rep and to a system admin, never to a management rep; the route refuses
 * one as well.
 */
export function InviteMgmtForm() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [sending, setSending] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSending(true);

    try {
      const res = await fetch("/api/admin/invite-mgmt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), name: name.trim() || undefined }),
      });

      if (!res.ok) {
        if (res.status === 409) toast.error(t("invite_exists"));
        else if (res.status === 400) toast.error(t("invite_invalid"));
        else if (res.status === 429) toast.error(t("invite_too_many"));
        else toast.error(t("invite_failed"));
        return;
      }

      toast.success(t("invite_sent"));
      setEmail("");
      setName("");
    } catch {
      toast.error(t("invite_failed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mt-10">
      <h2 className="section-label">{t("invite_title")}</h2>
      <form onSubmit={handleSubmit} className="card-dark">
        <p className="mb-4 text-sm text-[var(--color-text-secondary)]">{t("invite_desc")}</p>
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-[200px]">
            <label htmlFor="invite-email">{t("invite_email")}</label>
            <input
              id="invite-email"
              type="email"
              required
              maxLength={ACCOUNT_LIMITS.email}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="flex-1 min-w-[200px]">
            <label htmlFor="invite-name">{t("invite_name")}</label>
            <input
              id="invite-name"
              type="text"
              maxLength={ACCOUNT_LIMITS.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <button type="submit" disabled={sending} className="btn btn-primary disabled:opacity-50">
            {sending ? t("invite_sending") : t("invite_send")}
          </button>
        </div>
      </form>
    </div>
  );
}
