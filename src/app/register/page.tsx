"use client";

import { useEffect, useRef, useState, FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LanguagePicker } from "@/components/language-picker";
import { useI18n } from "@/components/i18n-provider";
import { ACCOUNT_LIMITS, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, normalizeEmail } from "@/lib/account-input";

type Step = 1 | 2 | 3;

export default function RegisterPage() {
  const router = useRouter();
  const { t } = useI18n();
  const [step, setStep] = useState<Step>(1);
  const [direction, setDirection] = useState<"forward" | "back">("forward");

  // Form state
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [phone, setPhone] = useState("");

  // UI state
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [unitLabel, setUnitLabel] = useState("");

  // Each step has a heading, and a new step starts at it: the button that led there is gone.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<Step>(1);
  useEffect(() => {
    if (shown.current !== step) heading.current?.focus();
    shown.current = step;
  }, [step]);

  function goTo(next: Step) {
    setDirection(next > step ? "forward" : "back");
    setStep(next);
  }

  function validateStep2(): boolean {
    const errors: Record<string, string> = {};

    if (!firstName.trim()) errors.firstName = t("register_error_first_name");
    if (!email.trim()) errors.email = t("register_error_email");
    else if (!normalizeEmail(email))
      errors.email = t("register_error_email_invalid");
    if (!username.trim()) errors.username = t("register_error_username");
    else if (!/^[a-z0-9_]{3,20}$/.test(username))
      errors.username = t("register_error_username_format");
    if (!password) errors.password = t("register_error_password");
    else if (password.length < PASSWORD_MIN_LENGTH)
      errors.password = t("register_error_password_length");
    if (password !== confirmPassword)
      errors.confirmPassword = t("register_error_confirm");

    setFieldErrors(errors);
    // To the first field that has to be corrected, in the order they are shown.
    const first = ["firstName", "email", "username", "password", "confirmPassword"].find((field) => errors[field]);
    if (first) document.getElementById(`register-${first}`)?.focus();
    return Object.keys(errors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");

    if (!validateStep2()) return;

    setLoading(true);

    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim() || undefined,
          email: email.trim(),
          username,
          password,
          phone: phone.trim() || undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || t("register_failed"));
        setLoading(false);
        return;
      }

      setUnitLabel(data.unitLabel || "");
      goTo(3);
    } catch {
      setError(t("register_error_unknown"));
    } finally {
      setLoading(false);
    }
  }

  /** What ties an input to its label and to the error under it. */
  const field = (name: string, required = false) => ({
    id: `register-${name}`,
    "aria-required": required || undefined,
    "aria-invalid": fieldErrors[name] ? true : undefined,
    "aria-describedby": fieldErrors[name] ? `register-${name}-error` : undefined,
  });

  return (
    <div className="min-h-screen flex items-center justify-center px-5 sm:px-6 py-12">
      <div className="fixed top-4 left-4 z-50">
        <LanguagePicker />
      </div>
      <div className="w-full max-w-lg">
        {/* Progress indicator */}
        <p className="sr-only">{t("register_step").replace("{step}", String(step)).replace("{total}", "3")}</p>
        <div className="flex items-center gap-0 mb-10" aria-hidden="true">
          {[1, 2, 3].map((s) => (
            <div key={s} className="flex-1 flex items-center">
              <div
                className="h-[3px] w-full transition-colors duration-300"
                style={{
                  backgroundColor:
                    s <= step
                      ? "var(--color-terracotta)"
                      : "var(--color-border)",
                }}
              />
            </div>
          ))}
        </div>

        {/* Step 1: Welcome */}
        {step === 1 && (
          <div
            key="step1"
            style={{
              animation: direction === "forward"
                ? "fadeSlideIn 0.35s ease forwards"
                : "fadeSlideInReverse 0.35s ease forwards",
            }}
          >
            <div className="text-center mb-8">
              <h1
                ref={heading}
                tabIndex={-1}
                className="font-display uppercase tracking-tight"
                // As large as the site's other headings, or as wide as a phone allows.
                style={{ color: "var(--color-offwhite)", fontSize: "clamp(1.5rem, 9.5vw, 2.5rem)" }}
              >
                {t("register_welcome")}
                <br />
                TenantNet<span style={{ color: "var(--color-terracotta-text)" }}>.NYC</span>
              </h1>
              <div
                className="mt-4 h-[2px] w-20 mx-auto"
                style={{ backgroundColor: "var(--color-terracotta)" }}
              />
            </div>

            <div
              className="border-t-2 border-b-2 py-3 mb-8 text-center"
              style={{ borderColor: "var(--color-border)" }}
            >
              <p className="font-display text-base sm:text-lg uppercase tracking-widest"
                style={{ color: "var(--color-offwhite)" }}>
                {t("register_building_name")}
              </p>
              <p
                className="font-display text-xs uppercase mt-1"
                style={{
                  letterSpacing: "0.2em",
                  color: "var(--color-text-secondary)",
                }}
              >
                {t("register_building_location")}
              </p>
            </div>

            <p
              className="text-sm leading-relaxed mb-8"
              style={{ color: "var(--color-text-secondary)" }}
            >
              {t("register_intro")}
            </p>

            <ul className="space-y-3 mb-10">
              {[t("register_feature_1"), t("register_feature_2"), t("register_feature_3"), t("register_feature_4")].map((item, i) => (
                <li key={i} className="flex items-start gap-3 text-sm">
                  <span
                    className="mt-[2px] w-[6px] h-[6px] shrink-0"
                    style={{ backgroundColor: "var(--color-terracotta)" }}
                  />
                  <span style={{ color: "var(--color-offwhite)" }}>{item}</span>
                </li>
              ))}
            </ul>

            <button
              onClick={() => goTo(2)}
              className="btn btn-primary w-full"
            >
              {t("register_get_started")}
            </button>
          </div>
        )}

        {/* Step 2: Create Account */}
        {step === 2 && (
          <div
            key="step2"
            style={{
              animation: direction === "forward"
                ? "fadeSlideIn 0.35s ease forwards"
                : "fadeSlideInReverse 0.35s ease forwards",
            }}
          >
            <div className="text-center mb-8">
              <h1
                ref={heading}
                tabIndex={-1}
                className="font-display uppercase tracking-tight"
                style={{ color: "var(--color-offwhite)", fontSize: "2rem" }}
              >
                {t("register_create_title")}
              </h1>
              <div
                className="mt-3 h-[2px] w-16 mx-auto"
                style={{ backgroundColor: "var(--color-terracotta)" }}
              />
            </div>

            {error && (
              <div
                role="alert"
                className="mb-6 px-4 py-3 text-sm"
                style={{
                  border: "2px solid var(--color-danger)",
                  backgroundColor: "rgba(196, 64, 64, 0.1)",
                  color: "var(--color-danger-text)",
                }}
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5">
              {/* First Name */}
              <Field
                id="register-firstName"
                label={t("register_first_name")}
                required
                error={fieldErrors.firstName}
              >
                <input
                  type="text"
                  {...field("firstName", true)}
                  autoComplete="given-name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  maxLength={ACCOUNT_LIMITS.name}
                />
              </Field>

              {/* Email */}
              <Field id="register-email" label={t("register_email")} required error={fieldErrors.email}>
                <input
                  type="email"
                  {...field("email", true)}
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={ACCOUNT_LIMITS.email}
                />
              </Field>

              {/* Username */}
              <Field id="register-username" label={t("register_username")} required error={fieldErrors.username}>
                <input
                  type="text"
                  {...field("username", true)}
                  autoComplete="username"
                  value={username}
                  onChange={(e) =>
                    setUsername(
                      e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "")
                    )
                  }
                  minLength={3}
                  maxLength={20}
                />
                <p
                  className="mt-1 text-xs"
                  style={{ color: "var(--color-text-secondary)" }}
                >
                  {t("register_username_help")}
                </p>
              </Field>

              {/* Password */}
              <Field id="register-password" label={t("register_password")} required error={fieldErrors.password}>
                <input
                  type="password"
                  {...field("password", true)}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  maxLength={PASSWORD_MAX_LENGTH}
                />
                <p className="mt-1 text-xs" style={{ color: "var(--color-text-secondary)" }}>
                  {t("reset_password_help")}
                </p>
              </Field>

              {/* Confirm Password */}
              <Field
                id="register-confirmPassword"
                label={t("register_confirm_password")}
                required
                error={fieldErrors.confirmPassword}
              >
                <input
                  type="password"
                  {...field("confirmPassword", true)}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </Field>

              {/* Optional divider */}
              <div className="flex items-center gap-3 py-2">
                <div
                  className="h-[1px] flex-1"
                  style={{ backgroundColor: "var(--color-border)" }}
                />
                <span
                  className="text-xs uppercase tracking-widest"
                  style={{ color: "var(--color-text-secondary)" }}
                >
                  {t("register_optional")}
                </span>
                <div
                  className="h-[1px] flex-1"
                  style={{ backgroundColor: "var(--color-border)" }}
                />
              </div>

              {/* Last Name */}
              <Field id="register-lastName" label={t("register_last_name")}>
                <input
                  type="text"
                  {...field("lastName")}
                  autoComplete="family-name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  maxLength={ACCOUNT_LIMITS.name}
                />
              </Field>

              {/* Phone */}
              <Field id="register-phone" label={t("register_phone")}>
                <input
                  type="tel"
                  {...field("phone")}
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="(555) 555-5555"
                  maxLength={ACCOUNT_LIMITS.phone}
                />
              </Field>

              <div className="flex gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => goTo(1)}
                  className="btn btn-outline"
                >
                  {t("register_back")}
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="btn btn-primary flex-1"
                >
                  {loading ? t("register_creating") : t("register_create")}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Step 3: Success */}
        {step === 3 && (
          <div
            key="step3"
            className="text-center"
            style={{
              animation: "fadeSlideIn 0.35s ease forwards",
            }}
          >
            <div
              className="w-14 h-14 mx-auto mb-6 flex items-center justify-center"
              style={{
                border: "2px solid var(--color-sage)",
                color: "var(--color-sage-text)",
              }}
            >
              <svg
                width="28"
                height="28"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="square"
                aria-hidden="true"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>

            <h1
              ref={heading}
              tabIndex={-1}
              className="font-display uppercase tracking-tight mb-4"
              style={{ color: "var(--color-offwhite)", fontSize: "2rem" }}
            >
              {t("register_success")} {firstName}!
            </h1>

            {unitLabel && (
              <p
                className="text-sm mb-6"
                style={{ color: "var(--color-text-secondary)" }}
              >
                {t("register_unit_info")} <strong style={{ color: "var(--color-offwhite)" }}>{t("common_unit")} {unitLabel}</strong>.
                {" "}{t("register_home_info")}
              </p>
            )}

            <div
              className="text-start p-5 mb-8"
              style={{
                border: "2px solid var(--color-border)",
                backgroundColor: "var(--color-charcoal-light)",
              }}
            >
              <p
                className="font-display text-xs uppercase tracking-widest mb-4"
                style={{ color: "var(--color-text-secondary)" }}
              >
                {t("register_quick_tips")}
              </p>
              <ul className="space-y-3">
                {[t("register_tip_1"), t("register_tip_2"), t("register_tip_3")].map((tip, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-3 text-sm"
                    style={{ color: "var(--color-offwhite)" }}
                  >
                    <span
                      className="mt-[2px] w-[6px] h-[6px] shrink-0"
                      style={{ backgroundColor: "var(--color-terracotta)" }}
                    />
                    {tip}
                  </li>
                ))}
              </ul>
            </div>

            <button
              onClick={() => {
                router.push("/dashboard");
                // The layouts were rendered before the unit had an account. Render them again.
                router.refresh();
              }}
              className="btn btn-primary w-full"
            >
              {t("register_go_dashboard")}
            </button>
          </div>
        )}
      </div>

      {/* Animations */}
      <style jsx>{`
        @keyframes fadeSlideIn {
          from {
            opacity: 0;
            transform: translateX(24px);
          }
          to {
            opacity: 1;
            transform: translateX(0);
          }
        }
        @keyframes fadeSlideInReverse {
          from {
            opacity: 0;
            transform: translateX(-24px);
          }
          to {
            opacity: 1;
            transform: translateX(0);
          }
        }
      `}</style>
    </div>
  );
}

function Field({
  id,
  label,
  required,
  error,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="font-display"
        style={{
          borderBottom: "none",
          paddingBottom: 0,
          marginBottom: "0.5rem",
          display: "block",
          fontSize: "0.7rem",
          letterSpacing: "0.12em",
          textTransform: "uppercase" as const,
          color: "var(--color-text-secondary)",
        }}
      >
        {label}{" "}
        {required && <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs" style={{ color: "var(--color-danger-text)" }}>
          {error}
        </p>
      )}
    </div>
  );
}
