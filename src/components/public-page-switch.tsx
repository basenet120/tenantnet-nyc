"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { useAdminI18n } from "./admin-i18n-provider";

/** Opens or closes the building's public page. PUT /api/admin/public-page decides again who may, and records it. */
export function PublicPageSwitch({ open }: { open: boolean }) {
  const { t } = useAdminI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function change() {
    if (!open && !window.confirm(t("public_page_confirm"))) return;
    setBusy(true);
    try {
      const response = await fetch("/api/admin/public-page", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open: !open }),
      });
      if (!response.ok) throw new Error();
      toast.success(t(open ? "public_page_was_closed" : "public_page_opened"));
      router.refresh();
    } catch {
      toast.error(t("public_page_failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" disabled={busy} onClick={change} className={`btn ${open ? "btn-outline" : "btn-primary"}`}>
      {t(busy ? "public_page_working" : open ? "public_page_do_close" : "public_page_do_open")}
    </button>
  );
}
