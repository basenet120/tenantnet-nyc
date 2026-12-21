"use client";

import { useI18n } from "./i18n-provider";

/** Opens the browser's print window, where a record is printed or saved as a PDF. */
export function PrintButton() {
  const { t } = useI18n();
  return (
    <button type="button" className="btn btn-primary" onClick={() => window.print()}>
      {t("print_button")}
    </button>
  );
}
