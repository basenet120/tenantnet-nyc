"use client";

import { useI18n } from "@/components/i18n-provider";

/** A page that failed while it was drawn. The bars around it, with the ways to other pages, are still there. */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();

  return (
    <div role="alert" className="container-narrow py-24 text-center">
      <h1 className="font-display uppercase text-offwhite">{t("error_title")}</h1>
      <p className="mt-4 text-sm text-[var(--color-text-secondary)]">{t("error_text")}</p>
      <button type="button" onClick={() => retry()} className="btn btn-primary mt-8">
        {t("error_retry")}
      </button>
    </div>
  );
}
