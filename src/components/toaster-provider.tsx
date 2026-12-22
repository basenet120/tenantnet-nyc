"use client";
import { Toaster } from "sonner";
import { useI18n } from "./i18n-provider";

// Above the bar at the bottom, which would lie under the message or be covered by it.
const OFFSET = { bottom: "5.5rem" };

export function ToasterProvider() {
  const { t } = useI18n();
  return (
    <Toaster
      position="bottom-right"
      offset={OFFSET}
      mobileOffset={OFFSET}
      // Long enough to be read, and closed by whoever has read it: some of what went wrong is
      // said nowhere else.
      duration={12000}
      closeButton
      containerAriaLabel={t("a11y_messages")}
      toastOptions={{
        closeButtonAriaLabel: t("a11y_close"),
        style: {
          background: "var(--color-charcoal-light)",
          border: "2px solid var(--color-border)",
          color: "var(--color-offwhite)",
          borderRadius: "0",
          fontFamily: "var(--font-body)",
        },
      }}
    />
  );
}
