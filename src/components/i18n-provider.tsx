"use client";

import { createContext, useContext, useEffect, useMemo } from "react";
import type { AppStrings } from "@/lib/get-app-strings";
import { clearTranslationCache, clearTranslationCacheOnSignOutElsewhere } from "@/lib/translation-cache";

type Translate = (key: keyof AppStrings) => string;

const I18nContext = createContext<{ t: Translate; lang: string }>({
  t: (key) => key,
  lang: "en",
});

export function I18nProvider({
  strings,
  lang,
  children,
}: {
  strings: AppStrings;
  lang: string;
  children: React.ReactNode;
}) {
  // One `t` for as long as the strings stay the same, so an effect can depend on it
  // without running again on every render.
  const value = useMemo(() => {
    const t: Translate = (key) => strings[key] ?? key;
    return { t, lang };
  }, [strings, lang]);

  // TranslatedText keeps its translations of posts and comments, private ones included, in
  // sessionStorage. This provider is on every page, so every open tab drops them when
  // another tab signs out. Earlier versions kept them in localStorage, where they outlived
  // the session: whatever one left in this browser goes the next time any page is opened.
  useEffect(() => {
    try {
      clearTranslationCache(window.localStorage);
      return clearTranslationCacheOnSignOutElsewhere(window.sessionStorage);
    } catch {
      // No storage in this browser: nothing was cached.
    }
  }, []);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
