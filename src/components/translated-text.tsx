"use client";

import { useState, useEffect } from "react";
import { useBrowserValue } from "@/lib/use-browser-value";

/**
 * Displays text translated to the user's preferred language.
 * Shows original text immediately, then swaps in translation.
 * Props:
 *  - text: the English (or original) text to display
 *  - lang: the viewer's preferred language
 *  - sourceType/sourceId: for cache keying
 *  - as: wrapper element (default "span")
 */
export function TranslatedText({
  text,
  lang,
  sourceType,
  sourceId,
  as: Tag = "span",
  className,
}: {
  text: string;
  lang: string;
  sourceType: string;
  sourceId: string;
  as?: "span" | "p" | "div" | "h2" | "h3";
  className?: string;
}) {
  const needsTranslation = lang !== "en" && text.trim() !== "";
  const cacheKey = `tn_t_${lang}_${sourceType}_${sourceId}`;

  // A translation this browser already has is shown once the page has hydrated.
  const cached = useBrowserValue(() => (needsTranslation ? localStorage.getItem(cacheKey) : null), null);
  const [fetched, setFetched] = useState<{ cacheKey: string; text: string } | null>(null);

  useEffect(() => {
    // Check localStorage cache first. Read here, not from `cached`: while the page hydrates
    // `cached` is still empty, and the request would go out for text the browser has.
    if (!needsTranslation || localStorage.getItem(cacheKey)) return;

    let cancelled = false;

    // The server translates the stored text of the post or comment that sourceId names.
    fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toLang: lang, sourceType, sourceId }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.translated) {
          setFetched({ cacheKey, text: data.translated });
          localStorage.setItem(cacheKey, data.translated);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [needsTranslation, cacheKey, text, lang, sourceType, sourceId]);

  const translated = needsTranslation ? cached || (fetched?.cacheKey === cacheKey ? fetched.text : text) : text;

  return <Tag className={className}>{translated}</Tag>;
}
