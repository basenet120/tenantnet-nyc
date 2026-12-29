/**
 * TranslatedText (src/components/translated-text.tsx) keeps translations of posts and
 * comments in sessionStorage, under keys that start with this. Earlier versions kept them
 * in localStorage, under the same keys.
 */
export const TRANSLATION_CACHE_PREFIX = "tn_t_";

type CachedIn = Pick<Storage, "length" | "key" | "removeItem">;

/**
 * Removes every cached translation from `storage`. They are translations of what the person
 * signed in could read, private posts included, and would otherwise stay in the browser for
 * whoever uses the device next. I18nProvider calls it on localStorage, for what earlier
 * versions left there.
 */
export function clearTranslationCache(storage: CachedIn): void {
  const cached: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(TRANSLATION_CACHE_PREFIX)) cached.push(key);
  }
  for (const key of cached) storage.removeItem(key);
}

// sessionStorage belongs to one tab, so a tab that signs out can empty only its own cache.
// On this channel it asks the browser's other open tabs to empty theirs, and to leave what they
// show (src/lib/leave-on-sign-out.ts). Every page also says there which account it was drawn for.
const SIGN_OUT_CHANNEL = "tn_translation_cache";
const SIGNED_OUT = "signed out";

function tell(said: unknown): void {
  const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
  channel.postMessage(said);
  channel.close();
}

function listen(react: (said: unknown) => void): () => void {
  const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
  channel.onmessage = (event) => react(event.data);
  return () => channel.close();
}

/**
 * Called when someone signs out. Removes the cached translations from `storage`, this tab's
 * sessionStorage, and has every other open tab of this browser remove its own.
 */
export function clearTranslationCacheInEveryTab(storage: CachedIn): void {
  clearTranslationCache(storage);
  tell(SIGNED_OUT);
}

/**
 * Removes the cached translations from `storage`, this tab's sessionStorage, whenever
 * another tab signs out. Returns what stops it listening.
 */
export function clearTranslationCacheOnSignOutElsewhere(storage: CachedIn): () => void {
  return onSignOutElsewhere(() => clearTranslationCache(storage));
}

/** Tells every other tab that nobody is signed in in this browser, as a sign-out does. */
export function tellNobody(): void {
  tell(SIGNED_OUT);
}

/** Calls `react` whenever another tab signs out. Returns what stops it listening. */
export function onSignOutElsewhere(react: () => void): () => void {
  return listen((said) => {
    if (said === SIGNED_OUT) react();
  });
}

/** Tells every other tab which account (accountTag() in auth.ts) is signed in now. */
export function tellAccount(account: string): void {
  tell({ account });
}

/** Calls `react` whenever another tab says that an account other than `account` is signed in. Returns what stops it listening. */
export function onOtherAccountElsewhere(account: string, react: () => void): () => void {
  return listen((said) => {
    const other = (said as { account?: unknown } | null)?.account;
    if (typeof other === "string" && other !== account) react();
  });
}
