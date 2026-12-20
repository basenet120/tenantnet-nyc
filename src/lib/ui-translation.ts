// What the app (src/lib/i18n.ts) and scripts/prewarm-translations.ts share about a
// translated set of interface strings. The app serves a stored translation as it is, so
// the script has to store exactly what the app would have stored for the same reply.
//
// This file imports nothing: the script runs outside Next.js.

/** A name in braces that the code fills in, as "{author}" in "Posted by {author}". */
const PLACEHOLDER = /\{\w+\}/g;

/** The line of the prompt about them. */
export const KEEP_PLACEHOLDERS =
  "Words in curly braces, such as {name} or {count}, are placeholders that the software fills in: keep every one exactly as written, braces included. Do not translate, rename, add or remove any, though it may move to wherever the sentence needs it.";

/** The placeholders of a text, whatever order the sentence puts them in. */
const placeholdersOf = (text: string) => (text.match(PLACEHOLDER) ?? []).sort().join(" ");

/**
 * The model's reply as the strings to store and serve: a value for every English key, in
 * the English order, and nothing else.
 *
 * A key keeps its English text when the reply has no text for it, or a text that has lost,
 * renamed or added a placeholder: a page then shows one English sentence rather than one
 * with a hole or a pair of braces in it. Throws when the reply is not a JSON object, so
 * that the caller stores nothing.
 */
export function readUiTranslation(english: Record<string, string>, reply: string): Record<string, string> {
  const raw = reply.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The translation is not a JSON object");
  }
  const translated = parsed as Record<string, unknown>;

  const broken: string[] = [];
  const strings = Object.entries(english).map(([key, source]) => {
    const value = Object.hasOwn(translated, key) ? translated[key] : undefined;
    if (typeof value !== "string" || value === "") return [key, source];
    if (placeholdersOf(value) !== placeholdersOf(source)) {
      broken.push(key);
      return [key, source];
    }
    return [key, value];
  });

  if (broken.length > 0) {
    console.warn(`[i18n] Kept the English text of ${broken.length} interface strings whose placeholders changed in translation: ${broken.join(", ")}`);
  }
  return Object.fromEntries(strings);
}
