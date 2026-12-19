import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRANSLATION_CACHE_PREFIX, clearTranslationCache } from "@/lib/translation-cache";

/** A browser's sessionStorage or localStorage, as far as clearing it goes. */
function storageWith(entries: Record<string, string>) {
  const items = new Map(Object.entries(entries));
  return {
    items,
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    removeItem: (key: string) => void items.delete(key),
  };
}

describe("clearTranslationCache", () => {
  it("removes every cached translation and nothing else", () => {
    const storage = storageWith({
      tn_t_es_post_title_1: "Sin calefacción",
      tn_t_es_post_body_1: "Texto de una publicación privada",
      tn_units_density: "compact",
      tn_t_zh_comment_body_7: "评论",
      theme: "dark",
      tn_t_ar_post_body_2: "نص",
    });

    clearTranslationCache(storage);

    expect([...storage.items.keys()]).toEqual(["tn_units_density", "theme"]);
  });

  it("does nothing to storage that holds no translations", () => {
    const storage = storageWith({ tn_units_density: "compact" });

    clearTranslationCache(storage);

    expect(storage.items.size).toBe(1);
  });

  // No test here has a browser, so what the components do with storage is read from their
  // source. It was also checked by hand in one: see the pull request that added these.
  const source = (path: string) => readFileSync(path, "utf8");

  // The keys are written by a component this module does not control. If it stops using
  // the prefix, signing out no longer clears what it stores.
  it("uses the prefix that TranslatedText writes its keys with", () => {
    const component = source("src/components/translated-text.tsx");

    expect(component).toContain("const cacheKey = `${TRANSLATION_CACHE_PREFIX}${");
    expect(component).not.toContain(TRANSLATION_CACHE_PREFIX);
  });

  // sessionStorage ends with the tab. localStorage would keep translations of private posts
  // in the browser after the session had expired or been ended from another device.
  it("is kept by TranslatedText in sessionStorage, and nowhere that outlives the tab", () => {
    const component = source("src/components/translated-text.tsx");

    expect(component).toContain("sessionStorage.getItem(cacheKey)");
    expect(component).toContain("sessionStorage.setItem(cacheKey,");
    expect(component).not.toContain("localStorage");
  });

  it("is cleared from sessionStorage by the sign-out button", () => {
    expect(source("src/app/settings/page.tsx")).toContain("clearTranslationCache(window.sessionStorage)");
  });

  // Versions before this one kept the cache in localStorage. The provider is on every page.
  it("is removed from localStorage, where older versions left it, on every page", () => {
    expect(source("src/components/i18n-provider.tsx")).toContain("clearTranslationCache(window.localStorage)");
    expect(source("src/app/layout.tsx")).toContain("<I18nProvider");
  });
});
