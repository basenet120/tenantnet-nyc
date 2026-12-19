import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRANSLATION_CACHE_PREFIX, clearTranslationCache } from "@/lib/translation-cache";

/** A browser's localStorage, as far as clearing it goes. */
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

  // The keys are written by a component this module does not control. If it stops using
  // the prefix, signing out no longer clears what it stores.
  it("uses the prefix that TranslatedText writes its keys with", () => {
    const component = readFileSync("src/components/translated-text.tsx", "utf8");

    expect(component).toContain(`\`${TRANSLATION_CACHE_PREFIX}\${`);
  });
});
