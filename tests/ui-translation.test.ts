import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adminStrings, appStrings } from "@/i18n/strings";
import landingStrings from "@/i18n/landing.en.json";
import { KEEP_PLACEHOLDERS, readUiTranslation } from "@/lib/ui-translation";

// src/lib/ui-translation.ts is what the app and scripts/prewarm-translations.ts share about
// a translated set of interface strings: the line of the prompt about placeholders, and how
// a reply becomes the strings that are stored and served. tests/i18n.test.ts shows the app
// using it, with the model mocked. The script cannot be loaded by a test (loading it runs
// it), so its source is read, as tests/interface-strings.test.ts does.

describe("readUiTranslation", () => {
  const english = { by: "Posted by {author}", moved: "Moved from {from} to {to}", save: "Save" };

  it("gives the translated strings of a reply, fenced or not", () => {
    const korean = { by: "{author} 님이 게시", moved: "{from}에서 {to}(으)로 이동", save: "저장" };

    expect(readUiTranslation(english, JSON.stringify(korean))).toEqual(korean);
    expect(readUiTranslation(english, "```json\n" + JSON.stringify(korean, null, 2) + "\n```")).toEqual(korean);
  });

  it("gives the English text for a string whose placeholders are not the English ones, or that has no text", () => {
    const reply = { by: "Publié par {auteur}", moved: "Déplacé de {from} vers {to}", save: null };

    expect(readUiTranslation(english, JSON.stringify(reply))).toEqual({ by: english.by, moved: reply.moved, save: english.save });
  });

  it("gives every English key, in the English order, and no other", () => {
    const reply = { extra: "Extra", save: "Enregistrer", by: "Publié par {author}" };

    expect(Object.entries(readUiTranslation(english, JSON.stringify(reply)))).toEqual([
      ["by", "Publié par {author}"],
      ["moved", english.moved],
      ["save", "Enregistrer"],
    ]);
  });

  it.each(["not JSON {", '"a text"', "[]", "null", "7", ""])("refuses the reply %j, so that nothing is stored for it", (reply) => {
    expect(() => readUiTranslation(english, reply)).toThrow();
  });

  it("does not take a string for translated because an object has a property of its name", () => {
    const inherited = { constructor: "Constructor", toString: "To text" };

    expect(readUiTranslation(inherited, "{}")).toEqual(inherited);
  });
});

describe("the interface strings as they are today", () => {
  const sets = { app: appStrings, admin: adminStrings, landing: landingStrings } as Record<string, Record<string, string>>;

  it("have placeholders, written the way the check reads them", () => {
    const withBraces = Object.values(sets).flatMap((strings) => Object.values(strings).filter((text) => /[{}]/.test(text)));

    expect(withBraces.length).toBeGreaterThan(10);
    // A brace that is not part of a {name} would be one the check cannot see.
    expect(withBraces.filter((text) => /[{}]/.test(text.replace(/\{\w+\}/g, "")))).toEqual([]);
  });

  it.each(Object.keys(sets))("pass the check unchanged when the %s set comes back as it was sent", (set) => {
    expect(readUiTranslation(sets[set], JSON.stringify(sets[set]))).toEqual(sets[set]);
  });
});

describe("scripts/prewarm-translations.ts", () => {
  const script = readFileSync("scripts/prewarm-translations.ts", "utf8");

  it("translates into every language but English, under the names the app gives the model", () => {
    expect(script).toMatch(/import \{ LANG_CODES, SUPPORTED_LANGS \} from "\.\.\/src\/lib\/languages\.js";/);
    expect(script).toMatch(/const LANGS = LANG_CODES\.filter\(\(code\) => code !== "en"\);/);
    expect(script).toMatch(/SUPPORTED_LANGS\[\w+\]\.label/);
    expect(script).toMatch(/SUPPORTED_LANGS\[\w+\]\.dir === "rtl"/);
  });

  it("tells the model to keep placeholders, in the words the app uses", () => {
    expect(script).toMatch(/import \{ KEEP_PLACEHOLDERS, readUiTranslation \} from "\.\.\/src\/lib\/ui-translation\.js";/);
    expect(script).toMatch(/^\$\{KEEP_PLACEHOLDERS\}$/m);
  });

  it("stores what the app would serve: every reply about interface strings is read by readUiTranslation", () => {
    // A reply the script parsed itself would be stored with whatever placeholders it has,
    // and the app serves a stored row as it is.
    expect(script).not.toMatch(/JSON\.parse\(/);
    // The first attempt and the retry.
    expect(script.match(/readUiTranslation\(strings, \w+\)/g)).toHaveLength(2);
  });
});
