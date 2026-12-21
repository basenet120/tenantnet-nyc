// The languages the site is offered in: the one list.
//
// Everything that names, lists or checks a language reads it from here: the picker, the
// routes that take a language, the prompts given to the translation model (which is told
// the target language by its `label`), and scripts/prewarm-translations.ts.
// tests/language.test.ts fails when another file keeps a list of its own.
//
// This file imports nothing, on purpose: the picker is a Client Component and the prewarm
// script runs outside Next.js. Server code may keep importing these names from
// src/lib/i18n.ts, which passes them on.
//
// `label` is the English name, `native` the name in the language itself, as the picker
// shows it. A new language is added at the end, so that the ones before it keep their
// place in the picker.
export const SUPPORTED_LANGS = {
  en: { label: "English", native: "English", dir: "ltr" },
  es: { label: "Spanish", native: "Español", dir: "ltr" },
  zh: { label: "Chinese", native: "中文", dir: "ltr" },
  ru: { label: "Russian", native: "Русский", dir: "ltr" },
  yi: { label: "Yiddish", native: "ייִדיש", dir: "rtl" },
  ar: { label: "Arabic", native: "العربية", dir: "rtl" },
  fr: { label: "French", native: "Français", dir: "ltr" },
  ht: { label: "Haitian Creole", native: "Kreyòl ayisyen", dir: "ltr" },
  bn: { label: "Bengali", native: "বাংলা", dir: "ltr" },
  ko: { label: "Korean", native: "한국어", dir: "ltr" },
} as const;

export type LangCode = keyof typeof SUPPORTED_LANGS;

/** True for the codes above and nothing else. `in` would also accept "constructor" or "toString". */
export function isSupportedLang(value: unknown): value is LangCode {
  return typeof value === "string" && Object.hasOwn(SUPPORTED_LANGS, value);
}

/** Every code, in the order of the list. */
export const LANG_CODES = Object.keys(SUPPORTED_LANGS) as LangCode[];

/** The languages written right to left. */
export const RTL_LANGS: LangCode[] = LANG_CODES.filter((code) => SUPPORTED_LANGS[code].dir === "rtl");

export const LANG_COOKIE = "tn_lang";
