import { getAppStrings } from "@/lib/get-app-strings";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("auth_invalid_title");

export default async function InvalidAuthPage() {
  const { t } = await getAppStrings();

  return (
    <div className="min-h-dvh flex items-center justify-center px-5 sm:px-6">
      <div className="border-2 border-[var(--color-border-light)] p-8 sm:p-12 max-w-lg w-full text-center">
        <div className="border-b-2 border-terracotta pb-4 mb-6">
          <h1 className="font-display text-3xl sm:text-4xl uppercase tracking-tight text-terracotta">
            {t("auth_invalid_title")}
          </h1>
        </div>

        <p className="text-[var(--color-text-secondary)] leading-relaxed mb-6">
          {t("auth_invalid_desc")}
        </p>

        <p className="text-sm text-offwhite font-medium uppercase tracking-wide">
          {t("auth_invalid_scan")}
        </p>
      </div>
    </div>
  );
}
