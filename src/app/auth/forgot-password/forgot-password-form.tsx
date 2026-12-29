"use client";

import { useState, FormEvent } from "react";
import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";
import { ACCOUNT_LIMITS } from "@/lib/account-input";
import { AccountPage, AccountPageError, AccountPageFooter } from "../account-page";

export function ForgotPasswordForm({ signInHref }: { signInHref: string }) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setSending(true);

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });

      // The answer is the same whether or not the address has an account, and so is this page.
      if (res.ok) setSent(true);
      else if (res.status === 400) setError(t("forgot_invalid_email"));
      else if (res.status === 429) setError(t("forgot_too_many"));
      else setError(t("login_error"));
    } catch {
      setError(t("login_error"));
    } finally {
      setSending(false);
    }
  }

  return (
    <AccountPage title={t("forgot_title")}>
      {sent ? (
        <div role="status" className="border-2 border-[var(--color-sage)] p-6 text-center">
          <p className="font-display text-lg uppercase text-[var(--color-sage-text)]">{t("forgot_sent_title")}</p>
          <p className="text-sm text-[var(--color-text-secondary)] mt-2">{t("forgot_sent_desc")}</p>
          <p className="text-sm text-[var(--color-text-secondary)] mt-4">{t("forgot_sent_hint")}</p>
        </div>
      ) : (
        <>
          {error && <AccountPageError>{error}</AccountPageError>}

          <p className="mb-6 text-sm" style={{ color: "var(--color-text-secondary)" }}>
            {t("forgot_desc")}
          </p>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="forgot-email">{t("forgot_email_label")}</label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="email"
                required
                maxLength={ACCOUNT_LIMITS.email}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <button type="submit" disabled={sending} className="btn btn-primary w-full disabled:opacity-50">
              {sending ? t("forgot_submitting") : t("forgot_submit")}
            </button>
          </form>
        </>
      )}

      <AccountPageFooter>
        <Link href={signInHref} style={{ color: "var(--color-terracotta-light)" }}>
          {t("forgot_back")}
        </Link>
      </AccountPageFooter>
    </AccountPage>
  );
}
