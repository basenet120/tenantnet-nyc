"use client";

import { useState, useEffect } from "react";
import { TRANSLATION_CACHE_PREFIX } from "@/lib/translation-cache";
import { useBrowserValue } from "@/lib/use-browser-value";

/** A short, stable name for `text`: enough to tell one version of a text from the next. */
function textVersion(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = (hash * 33 + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}

/**
 * Displays text translated to the user's preferred language.
 * Shows original text immediately, then swaps in translation.
 * Props:
 *  - text: the English (or original) text to display
 *  - lang: the viewer's preferred language
 *  - textLang: the language `text` is in, so that a screen reader reads it as that language
 *    until the translation is there
 *  - sourceType/sourceId: for cache keying
 *  - as: wrapper element (default "span")
 */
export function TranslatedText({
  text,
  lang,
  textLang,
  sourceType,
  sourceId,
  as: Tag = "span",
  className,
}: {
  text: string;
  lang: string;
  textLang: string;
  sourceType: string;
  sourceId: string;
  as?: "span" | "p" | "div" | "h2" | "h3";
  className?: string;
}) {
  const needsTranslation = lang !== "en" && text.trim() !== "";
  // The text is part of the key: a draft can be changed, and the translation of what it
  // said before must not be shown for what it says now.
  const cacheKey = `${TRANSLATION_CACHE_PREFIX}${lang}_${sourceType}_${sourceId}_${textVersion(text)}`;

  // A translation this tab already has is shown once the page has hydrated. The cache is
  // sessionStorage, which ends with the tab: these are translations of what the person
  // signed in could read, private posts included, and must not outlive their session by long.
  const cached = useBrowserValue(() => (needsTranslation ? sessionStorage.getItem(cacheKey) : null), null);
  const [fetched, setFetched] = useState<{ cacheKey: string; text: string } | null>(null);

  useEffect(() => {
    // Check the cache first. Read here, not from `cached`: while the page hydrates
    // `cached` is still empty, and the request would go out for text the browser has.
    if (!needsTranslation || sessionStorage.getItem(cacheKey)) return;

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
          sessionStorage.setItem(cacheKey, data.translated);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [needsTranslation, cacheKey, text, lang, sourceType, sourceId]);

  const translated = needsTranslation ? cached || (fetched?.cacheKey === cacheKey ? fetched.text : null) : null;

  return (
    <Tag className={className} lang={translated ? lang : textLang} dir="auto">
      {translated || text}
    </Tag>
  );
}
