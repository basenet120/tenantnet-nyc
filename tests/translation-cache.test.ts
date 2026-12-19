import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  TRANSLATION_CACHE_PREFIX,
  clearTranslationCache,
  clearTranslationCacheInEveryTab,
  clearTranslationCacheOnSignOutElsewhere,
} from "@/lib/translation-cache";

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

});

// sessionStorage belongs to one tab. Each storage below stands for the tab it belongs to.
describe("signing out in one tab", () => {
  it("clears the translations cached in that tab and in every other open tab", async () => {
    const signingOut = storageWith({ tn_t_es_post_title_1: "Sin calefacción", tn_units_density: "compact" });
    const leftOpen = storageWith({ tn_t_es_post_body_2: "Texto de una publicación privada", theme: "dark" });
    const stopListening = clearTranslationCacheOnSignOutElsewhere(leftOpen);

    clearTranslationCacheInEveryTab(signingOut);

    expect([...signingOut.items.keys()]).toEqual(["tn_units_density"]);
    await vi.waitFor(() => expect([...leftOpen.items.keys()]).toEqual(["theme"]));
    stopListening();
  });

  it("leaves a tab that has stopped listening alone", async () => {
    const stopped = storageWith({ tn_t_es_post_title_1: "Sin calefacción" });
    const listening = storageWith({ tn_t_es_post_title_1: "Sin calefacción" });
    clearTranslationCacheOnSignOutElsewhere(stopped)();
    const stopListening = clearTranslationCacheOnSignOutElsewhere(listening);

    clearTranslationCacheInEveryTab(storageWith({}));

    // Once the message has reached the tab that listens, it has reached every tab it will.
    await vi.waitFor(() => expect(listening.items.size).toBe(0));
    expect(stopped.items.size).toBe(1);
    stopListening();
  });
});

describe("the translation cache", () => {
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

  it("is cleared by the sign-out button, in every tab", () => {
    expect(source("src/app/settings/page.tsx")).toContain("clearTranslationCacheInEveryTab(window.sessionStorage)");
  });

  // I18nProvider is on every page, so every open tab listens for a sign-out in another, and
  // what versions before this one left in localStorage goes the next time any page is opened.
  it("is looked after on every page: older versions' localStorage, and a sign-out in another tab", () => {
    const provider = source("src/components/i18n-provider.tsx");

    expect(provider).toContain("clearTranslationCache(window.localStorage)");
    expect(provider).toContain("clearTranslationCacheOnSignOutElsewhere(window.sessionStorage)");
    expect(source("src/app/layout.tsx")).toContain("<I18nProvider");
  });
});
