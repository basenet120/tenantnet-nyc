"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useI18n } from "./i18n-provider";

/** For the unit that wrote a draft: delete it, after a second click. DELETE /api/posts/[id] refuses anyone else. */
export function DraftActions({ postId }: { postId: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function handleDelete() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setDeleting(true);
    try {
      const res = await fetch(`/api/posts/${postId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete the draft");
      toast.success(t("post_draft_deleted"));
      router.push("/dashboard");
      // The dashboard may be in the router's cache with the draft still on it.
      router.refresh();
    } catch {
      toast.error(t("post_draft_delete_failed"));
      setConfirming(false);
      setDeleting(false);
    }
  }

  return (
    <>
      <span role="status" className="sr-only">{confirming ? t("a11y_confirm_again") : ""}</span>
      {confirming && (
        <button type="button" onClick={() => setConfirming(false)} disabled={deleting} className="btn btn-sm btn-outline">
          {t("mod_cancel")}
        </button>
      )}
      <button type="button" onClick={handleDelete} disabled={deleting} className="btn btn-sm btn-danger">
        {confirming ? t("post_draft_delete_confirm") : t("post_draft_delete")}
      </button>
    </>
  );
}
