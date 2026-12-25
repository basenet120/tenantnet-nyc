"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ImageUpload } from "@/components/image-upload";
import { useI18n } from "./i18n-provider";

function getLangFromCookie(): string {
  if (typeof document === "undefined") return "en";
  const match = document.cookie.match(/tn_lang=([a-z]{2})/);
  return match?.[1] ?? "en";
}

export function CommentForm({ postId }: { postId: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const [content, setContent] = useState("");
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  /** How many comments were posted from this form: the photos of one do not stay for the next. */
  const [posted, setPosted] = useState(0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    // Emptied, so that the browser says from now on that something has to be written.
    if (!content.trim()) return setContent("");

    setSubmitting(true);

    try {
      const res = await fetch("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId, content, imageUrls, language: getLangFromCookie() }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t("comment_failed"));
      }

      setContent("");
      setImageUrls([]);
      setPosted((count) => count + 1);
      router.refresh();
      toast.success(t("comment_posted"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("comment_failed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="comment">{t("comment_label")}</label>
        <textarea
          id="comment"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={t("comment_placeholder")}
          rows={3}
          required
          className="w-full border-2 border-border bg-charcoal-light text-offwhite placeholder-[var(--color-text-secondary)] px-3 py-3 text-sm transition-colors"
        />
      </div>
      <ImageUpload key={posted} maxImages={3} onImagesChange={setImageUrls} />
      <button
        type="submit"
        disabled={submitting}
        className="btn btn-primary font-display text-[0.8125rem] tracking-[0.08em] uppercase disabled:opacity-40 disabled:cursor-not-allowed transition-all"
      >
        {submitting ? t("comment_posting") : t("comment_post")}
      </button>
    </form>
  );
}
