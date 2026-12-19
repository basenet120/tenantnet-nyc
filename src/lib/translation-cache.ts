/**
 * TranslatedText (src/components/translated-text.tsx) keeps translations of posts and
 * comments in sessionStorage, under keys that start with this. Earlier versions kept them
 * in localStorage, under the same keys.
 */
export const TRANSLATION_CACHE_PREFIX = "tn_t_";

/**
 * Removes every cached translation from `storage`. They are translations of what the person
 * signed in could read, private posts included, and would otherwise stay in the browser for
 * whoever uses the device next. Called on sessionStorage when someone signs out, and on
 * localStorage by I18nProvider, for what earlier versions left there.
 */
export function clearTranslationCache(storage: Pick<Storage, "length" | "key" | "removeItem">): void {
  const cached: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(TRANSLATION_CACHE_PREFIX)) cached.push(key);
  }
  for (const key of cached) storage.removeItem(key);
}
