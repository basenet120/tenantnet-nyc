"use client";

import { useState, FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";
import { AccountPage, AccountPageError, AccountPageFooter } from "../auth/account-page";

const LABEL = { marginBottom: "0.5rem", fontSize: "0.7rem", letterSpacing: "0.12em", textTransform: "uppercase" } as const;

export default function LoginPage() {
  const router = useRouter();
  const { t } = useI18n();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/tenant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || t("login_error"));
        setLoading(false);
        return;
      }

      router.push("/dashboard");
      // The layouts were rendered before the sign-in. Render them again, for this session.
      router.refresh();
    } catch {
      setError(t("login_error"));
      setLoading(false);
    }
  }

  return (
    <AccountPage title={t("login_title")}>
      {error && <AccountPageError>{error}</AccountPageError>}

      <form onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label htmlFor="login-username" className="font-display" style={LABEL}>
            {t("login_username_label")}
          </label>
          <input
            id="login-username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase())}
            required
          />
        </div>

        <div>
          <label htmlFor="login-password" className="font-display" style={LABEL}>
            {t("login_password_label")}
          </label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>

        <button type="submit" disabled={loading} className="btn btn-primary w-full mt-6">
          {loading ? t("login_signing_in") : t("login_sign_in")}
        </button>
      </form>

      <p className="mt-5 text-center text-sm">
        <Link href="/auth/forgot-password" style={{ color: "var(--color-terracotta-light)" }}>
          {t("login_forgot_password")}
        </Link>
      </p>

      <AccountPageFooter>
        {t("login_first_time")}{" "}
        <Link href="/" className="underline" style={{ color: "var(--color-terracotta-light)" }}>
          {t("login_scan_qr")}
        </Link>
      </AccountPageFooter>
    </AccountPage>
  );
}
