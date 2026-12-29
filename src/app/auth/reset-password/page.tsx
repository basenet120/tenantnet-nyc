"use client";

import { useState, useSyncExternalStore, FormEvent } from "react";
import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/account-input";
import { AccountPage, AccountPageError, AccountPageFooter } from "../account-page";

// The emailed link carries its token in the URL fragment (passwordResetLink in
// src/lib/password-reset.ts). A browser keeps the fragment to itself, so the token reaches
// the server once: in the body of the request that sets the new password.
const onHashChange = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};
const hashInBrowser = () => window.location.hash;
const hashOnServer = () => null;

// A link styled as a button: the global a:hover colour would otherwise paint its label in
// the button's own colour.
const BUTTON_LABEL = { color: "var(--color-offwhite)" };

export default function ResetPasswordPage() {
  const { t } = useI18n();
  // null while the page is rendered on the server, which never sees the fragment.
  const hash = useSyncExternalStore(onHashChange, hashInBrowser, hashOnServer);
  const token = hash === null ? null : (new URLSearchParams(hash.slice(1)).get("token") ?? "");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [linkRefused, setLinkRefused] = useState(false);
  const [account, setAccount] = useState<"unit" | "admin" | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");

    if (password !== confirmPassword) {
      setError(t("reset_mismatch"));
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
      setError(t("reset_password_length"));
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => null);

      if (res.ok) setAccount(data?.account === "admin" ? "admin" : "unit");
      else if (res.status === 429) setError(t("reset_too_many"));
      else if (data?.code === "invalid_link") setLinkRefused(true);
      else if (data?.code === "invalid_password") setError(t("reset_password_length"));
      else setError(t("login_error"));
    } catch {
      setError(t("login_error"));
    } finally {
      setSaving(false);
    }
  }

  if (account) {
    return (
      <AccountPage title={t("reset_title")}>
        <div role="status" className="border-2 border-[var(--color-sage)] p-6 text-center">
          <p className="font-display text-lg uppercase text-[var(--color-sage-text)]">{t("reset_done_title")}</p>
          <p className="text-sm text-[var(--color-text-secondary)] mt-2">{t("reset_done_desc")}</p>
        </div>
        <Link
          href={account === "admin" ? "/admin/login" : "/login"}
          className="btn btn-primary w-full mt-6 no-underline"
          style={BUTTON_LABEL}
        >
          {t("reset_sign_in")}
        </Link>
      </AccountPage>
    );
  }

  if (linkRefused || token === "") {
    return (
      <AccountPage title={t("reset_title")}>
        <AccountPageError>{t("reset_invalid_link")}</AccountPageError>
        <Link href="/auth/forgot-password" className="btn btn-primary w-full no-underline" style={BUTTON_LABEL}>
          {t("reset_request_new")}
        </Link>
        <AccountPageFooter>
          <Link href="/login" style={{ color: "var(--color-terracotta-light)" }}>
            {t("forgot_back")}
          </Link>
        </AccountPageFooter>
      </AccountPage>
    );
  }

  return (
    <AccountPage title={t("reset_title")}>
      {error && <AccountPageError>{error}</AccountPageError>}

      <form onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label htmlFor="reset-password">{t("reset_new_password")}</label>
          <input
            id="reset-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="mt-1 text-xs" style={{ color: "var(--color-text-secondary)" }}>
            {t("reset_password_help")}
          </p>
        </div>

        <div>
          <label htmlFor="reset-confirm-password">{t("reset_confirm_password")}</label>
          <input
            id="reset-confirm-password"
            type="password"
            autoComplete="new-password"
            required
            maxLength={PASSWORD_MAX_LENGTH}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </div>

        <button type="submit" disabled={saving || token === null} className="btn btn-primary w-full disabled:opacity-50">
          {saving ? t("reset_submitting") : t("reset_submit")}
        </button>
      </form>
    </AccountPage>
  );
}
