"use client";

import { useState, useEffect, FormEvent } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";
import { ToggleSwitch } from "@/components/toggle-switch";
import { ACCOUNT_LIMITS, PASSWORD_MAX_LENGTH } from "@/lib/account-input";
import { leave } from "@/lib/leave-on-sign-out";
import { forgetUnder, secretsUnder } from "@/lib/message-store";
import { isSystemAdminRole } from "@/lib/permissions";
import { roleText } from "@/lib/role-wording";
import { clearTranslationCacheInEveryTab } from "@/lib/translation-cache";
import { AccountPageError } from "../auth/account-page";

type Settings = {
  type?: "unit" | "admin";
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  username: string | null;
  phone: string | null;
  label: string;
  role?: string;
  notifyNewPosts: boolean;
  notifyComments: boolean;
  notifyStatusChange: boolean;
  notifyBulletins: boolean;
  /** The names this account's keys for private messages have in a browser. Missing for an account that takes no part in them. */
  messageTags?: string[];
};

export default function SettingsPage() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  // Whether this browser holds keys for the account's messages, and whether they go when it signs out.
  const [hasMessages, setHasMessages] = useState(false);
  const [forgetMessages, setForgetMessages] = useState(true);

  // Profile form
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  // A password reset link goes to the email address, so changing it takes the current password.
  const [emailPassword, setEmailPassword] = useState("");
  const [profileError, setProfileError] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  // Password form
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  // Notification toggles
  const [notifyNewPosts, setNotifyNewPosts] = useState(true);
  const [notifyComments, setNotifyComments] = useState(true);
  const [notifyStatusChange, setNotifyStatusChange] = useState(true);
  const [notifyBulletins, setNotifyBulletins] = useState(true);
  const [savingNotifications, setSavingNotifications] = useState(false);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load settings");
        return r.json();
      })
      .then((data: Settings) => {
        setSettings(data);
        setFirstName(data.firstName || "");
        setLastName(data.lastName || "");
        setEmail(data.email || "");
        setUsername(data.username || "");
        setPhone(data.phone || "");
        setNotifyNewPosts(data.notifyNewPosts);
        setNotifyComments(data.notifyComments);
        setNotifyStatusChange(data.notifyStatusChange);
        setNotifyBulletins(data.notifyBulletins);
        setLoading(false);
        // A browser that keeps nothing holds no keys either.
        secretsUnder(data.messageTags ?? []).then(
          (secrets) => setHasMessages(secrets.length > 0),
          () => {},
        );
      })
      .catch(() => {
        toast.error(t("settings_load_error"));
        setLoading(false);
      });
  }, [t]);

  /** What tells the site which of the account's browsers this one is, if messages are on in it. */
  const messageSecrets = () => secretsUnder(settings?.messageTags ?? []).catch(() => []);

  // Addresses are stored trimmed and in lowercase.
  const typedEmail = email.trim().toLowerCase();
  const emailChanged = typedEmail !== (settings?.email ?? "");

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileError("");
    setSavingProfile(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName,
          lastName,
          email,
          username,
          phone,
          ...(emailChanged && { currentPassword: emailPassword }),
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        setProfileError(data.error || t("settings_error"));
        return;
      }
      toast.success(t("settings_profile_updated"));
      setSettings((current) => current && { ...current, email: typedEmail });
      setEmailPassword("");
    } catch {
      setProfileError(t("settings_error"));
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordError("");
    if (newPassword !== confirmPassword) {
      setPasswordError(t("settings_passwords_mismatch"));
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError(t("settings_password_length"));
      return;
    }
    setSavingPassword(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // A new password turns messages off in every other browser of the account: this one says which it is.
        body: JSON.stringify({ currentPassword, newPassword, ...(settings?.messageTags && { messageSecrets: await messageSecrets() }) }),
      });
      if (!res.ok) {
        const data = await res.json();
        setPasswordError(data.error || t("settings_error"));
        return;
      }
      toast.success(t("settings_password_changed"));
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch {
      setPasswordError(t("settings_error"));
    } finally {
      setSavingPassword(false);
    }
  }

  async function saveNotifications() {
    setSavingNotifications(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          notifyNewPosts,
          notifyComments,
          notifyStatusChange,
          notifyBulletins,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        toast.error(data.error || t("settings_error"));
        return;
      }
      toast.success(t("settings_prefs_saved"));
    } catch {
      toast.error(t("settings_error"));
    } finally {
      setSavingNotifications(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        {/* A page has its one heading from the start: this is what the server sends. */}
        <h1 className="sr-only">{t("settings_title")}</h1>
        <p role="status" className="text-sm" style={{ color: "var(--color-text-secondary)" }}>{t("loading")}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      {/* Header */}
      <header
        className="border-b-2 px-5 sm:px-6 py-4"
        style={{ borderColor: "var(--color-border)", backgroundColor: "var(--color-charcoal-light)" }}
      >
        <div className="max-w-2xl mx-auto flex items-center gap-3">
          <Link
            href={settings?.type === "admin" ? (isSystemAdminRole(settings.role) ? "/admin/system" : "/admin") : "/dashboard"}
            className="hover:opacity-70 transition-opacity"
            style={{ color: "var(--color-text-secondary)" }}
            aria-label={t("nav_back_dashboard")}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 rtl:-scale-x-100" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z" clipRule="evenodd" />
            </svg>
          </Link>
          <div className="flex-1">
            <h1 className="font-display text-xl uppercase tracking-tight" style={{ color: "var(--color-offwhite)" }}>
              {t("settings_title")}
            </h1>
            <p className="text-xs" style={{ color: "var(--color-text-secondary)" }}>
              {settings?.type === "admin" ? roleText(settings.role ?? "", t) : `${t("common_unit")} ${settings?.label}`}
            </p>
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-5 sm:px-6 py-8 space-y-10">

        {settings?.type === "admin" && (
          <section>
            <h2
              className="font-display text-sm uppercase tracking-widest pb-2 mb-6 border-b-2"
              style={{ color: "var(--color-terracotta-text)", borderColor: "var(--color-border)" }}
            >
              {t("settings_profile")}
            </h2>
            <dl className="space-y-3 text-sm">
              {settings.firstName && (
                <div className="flex justify-between border-b border-[var(--color-border)] pb-2">
                  <dt style={{ color: "var(--color-text-secondary)" }}>{t("settings_first_name")}</dt>
                  <dd className="text-offwhite">{settings.firstName}</dd>
                </div>
              )}
              {settings.email && (
                <div className="flex justify-between border-b border-[var(--color-border)] pb-2">
                  <dt style={{ color: "var(--color-text-secondary)" }}>{t("settings_email")}</dt>
                  <dd className="text-offwhite">{settings.email}</dd>
                </div>
              )}
              {settings.role && (
                <div className="flex justify-between border-b border-[var(--color-border)] pb-2">
                  <dt style={{ color: "var(--color-text-secondary)" }}>{t("settings_role")}</dt>
                  <dd className="text-offwhite">{roleText(settings.role, t)}</dd>
                </div>
              )}
            </dl>
          </section>
        )}

        {/* ── PROFILE (unit only) ── */}
        {settings?.type !== "admin" && (
        <section>
          <h2
            className="font-display text-sm uppercase tracking-widest pb-2 mb-6 border-b-2"
            style={{ color: "var(--color-terracotta-text)", borderColor: "var(--color-border)" }}
          >
            {t("settings_profile")}
          </h2>
          <form onSubmit={saveProfile} className="space-y-4">
            {profileError && <AccountPageError>{profileError}</AccountPageError>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="settings-firstName" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_first_name")} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
                </label>
                <input id="settings-firstName" type="text" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} required maxLength={ACCOUNT_LIMITS.name} />
              </div>
              <div>
                <label htmlFor="settings-lastName" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_last_name")}
                </label>
                <input id="settings-lastName" type="text" autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} maxLength={ACCOUNT_LIMITS.name} />
              </div>
            </div>

            <div>
              <label htmlFor="settings-email" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                {t("settings_email")} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
              </label>
              <input id="settings-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={ACCOUNT_LIMITS.email} />
            </div>

            {emailChanged && (
              <div>
                <label htmlFor="settings-email-password" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_current_password")} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
                </label>
                <input
                  id="settings-email-password"
                  type="password"
                  autoComplete="current-password"
                  value={emailPassword}
                  onChange={(e) => setEmailPassword(e.target.value)}
                  required
                />
                <p className="text-xs mt-1" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_email_needs_password")}
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="settings-username" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_username")} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
                </label>
                <input
                  id="settings-username"
                  type="text" autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
                  required
                  minLength={3}
                  maxLength={20}
                />
              </div>
              <div>
                <label htmlFor="settings-phone" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_phone")}
                </label>
                <input id="settings-phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(555) 555-5555" maxLength={ACCOUNT_LIMITS.phone} />
              </div>
            </div>

            <button type="submit" disabled={savingProfile} className="btn btn-primary">
              {savingProfile ? t("settings_saving") : t("settings_save_profile")}
            </button>
          </form>
        </section>
        )}

        {/* ── PASSWORD (everyone) ── */}
        <section>
          <h2
            className="font-display text-sm uppercase tracking-widest pb-2 mb-6 border-b-2"
            style={{ color: "var(--color-terracotta-text)", borderColor: "var(--color-border)" }}
          >
            {t("settings_change_password")}
          </h2>
          <form onSubmit={savePassword} className="space-y-4">
            {passwordError && <AccountPageError>{passwordError}</AccountPageError>}
            <div>
              <label htmlFor="settings-current-password" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                {t("settings_current_password")}
              </label>
              <input id="settings-current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="settings-new-password" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_new_password")}
                </label>
                <input id="settings-new-password" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} maxLength={PASSWORD_MAX_LENGTH} />
              </div>
              <div>
                <label htmlFor="settings-confirm-password" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
                  {t("settings_confirm_password")}
                </label>
                <input id="settings-confirm-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required maxLength={PASSWORD_MAX_LENGTH} />
              </div>
            </div>
            {settings?.messageTags && (
              <p className="text-xs" style={{ color: "var(--color-text-secondary)" }}>
                {t("messages_new_password")}
              </p>
            )}
            <button type="submit" disabled={savingPassword} className="btn btn-outline">
              {savingPassword ? t("settings_changing") : t("settings_change_password")}
            </button>
          </form>
        </section>

        {/* ── NOTIFICATIONS (unit only) ── */}
        {settings?.type !== "admin" && (
        <section>
          <h2
            className="font-display text-sm uppercase tracking-widest pb-2 mb-6 border-b-2"
            style={{ color: "var(--color-terracotta-text)", borderColor: "var(--color-border)" }}
          >
            {t("settings_notifications")}
          </h2>
          <div className="space-y-4">
            <ToggleSwitch
              label={t("settings_notify_posts")}
              description={t("settings_notify_posts_desc")}
              checked={notifyNewPosts}
              onChange={setNotifyNewPosts}
            />
            <ToggleSwitch
              label={t("settings_notify_comments")}
              description={t("settings_notify_comments_desc")}
              checked={notifyComments}
              onChange={setNotifyComments}
            />
            <ToggleSwitch
              label={t("settings_notify_status")}
              description={t("settings_notify_status_desc")}
              checked={notifyStatusChange}
              onChange={setNotifyStatusChange}
            />
            <ToggleSwitch
              label={t("settings_notify_bulletins")}
              description={t("settings_notify_bulletins_desc")}
              checked={notifyBulletins}
              onChange={setNotifyBulletins}
            />

            <button
              onClick={saveNotifications}
              disabled={savingNotifications}
              className="btn btn-primary"
            >
              {savingNotifications ? t("settings_saving") : t("settings_save_prefs")}
            </button>
          </div>
        </section>
        )}

        {/* ── LOGOUT (everyone) ── */}
        <section>
          <h2
            className="font-display text-sm uppercase tracking-widest pb-2 mb-6 border-b-2"
            style={{ color: "var(--color-danger-text)", borderColor: "var(--color-border)" }}
          >
            {t("settings_account")}
          </h2>
          {hasMessages && (
            <div className="mb-4">
              <ToggleSwitch label={t("messages_signout")} description={t("messages_signout_about")} checked={forgetMessages} onChange={setForgetMessages} />
            </div>
          )}
          <div
            className="flex items-center justify-between p-4 border-2"
            style={{ borderColor: "var(--color-border)", backgroundColor: "var(--color-charcoal-light)" }}
          >
            <div>
              <p className="text-sm font-bold" style={{ color: "var(--color-offwhite)" }}>{t("settings_logout")}</p>
              <p className="text-xs mt-0.5" style={{ color: "var(--color-text-secondary)" }}>
                {t("settings_logout_desc")}
              </p>
            </div>
            <button
              onClick={async () => {
                setLoggingOut(true);
                try {
                  const secrets = hasMessages && forgetMessages ? await messageSecrets() : [];
                  const response = await fetch("/api/auth/logout", {
                    method: "POST",
                    ...(secrets.length > 0 && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageSecrets: secrets }) }),
                  });
                  // The site did not do it: the session stands, and so do the keys of the messages.
                  if (!response.ok) throw new Error("Not signed out");
                  // Once the site has removed this browser: until then the keys are still good for something.
                  if (secrets.length > 0) await forgetUnder(settings?.messageTags ?? []).catch(() => {});
                  // Translations of the posts this person could read, private ones included,
                  // are cached in each open tab. They leave with the session.
                  try {
                    clearTranslationCacheInEveryTab(window.sessionStorage);
                  } catch {
                    // No storage in this browser: nothing was cached.
                  }
                  leave();
                } catch {
                  toast.error(t("settings_error"));
                  setLoggingOut(false);
                }
              }}
              disabled={loggingOut}
              className="btn btn-danger btn-sm"
            >
              {loggingOut ? t("settings_logging_out") : t("settings_logout")}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
