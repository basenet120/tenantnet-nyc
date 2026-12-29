import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POST as createCommentRoute } from "@/app/api/comments/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import { POST as setLanguage } from "@/app/api/set-language/route";
import { POST as translate } from "@/app/api/translate/route";
import { newYorkTime } from "@/lib/audit-log";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { getLang } from "@/lib/get-lang";
import { isSupportedLang, LANG_COOKIE, RTL_LANGS, SUPPORTED_LANGS } from "@/lib/i18n";
import { LANG_CODES, SUPPORTED_LANGS as THE_LIST } from "@/lib/languages";
import { requestCookies } from "./helpers/cookies";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Names every object has. `"constructor" in SUPPORTED_LANGS` is true, and a language that
// slips through is put into the translation prompt and paid for.
const INHERITED = ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"];

const TEN = ["en", "es", "zh", "ru", "yi", "ar", "fr", "ht", "bn", "ko"];
const ADDED = ["fr", "ht", "bn", "ko"];

// Codes of languages the site does not have, a region and a capital on ones it does, and
// the names people might type instead of a code.
const UNKNOWN = ["de", "pt", "ja", "kr", "cr", "FR", "Ko", "fr-CA", "fr_FR", "ht-HT", "french", "kreyol", " fr", "fr "];

describe("a language code", () => {
  it("is one of the ten the site has", () => {
    expect(TEN.every(isSupportedLang)).toBe(true);
    expect([...INHERITED, ...UNKNOWN, "xx", "EN", "", undefined, null, 7, ["es"]].filter(isSupportedLang)).toEqual([]);
  });

  it.each(INHERITED)("cannot be set to %s", async (lang) => {
    const response = await setLanguage(apiRequest("/api/set-language", { body: { lang } }));

    expect(response.status).toBe(400);
    expect(requestCookies.has(LANG_COOKIE)).toBe(false);
  });

  it.each(INHERITED)("is read as English when the cookie says %s", async (lang) => {
    requestCookies.set(LANG_COOKIE, lang);

    expect(await getLang()).toBe("en");
  });

  it("is kept when it is a real one", async () => {
    const response = await setLanguage(apiRequest("/api/set-language", { body: { lang: "es" } }));

    expect(response.status).toBe(200);
    expect(await getLang()).toBe("es");
  });
});

describe("the ten languages", () => {
  it("are the six the site had, in the order they had, and then French, Haitian Creole, Bengali and Korean", () => {
    expect(Object.keys(SUPPORTED_LANGS)).toEqual(TEN);
    expect(LANG_CODES).toEqual(TEN);
  });

  it("have the English name the translation model is told and the name the picker shows", () => {
    expect(Object.fromEntries(ADDED.map((code) => [code, SUPPORTED_LANGS[code as keyof typeof SUPPORTED_LANGS]]))).toEqual({
      fr: { label: "French", native: "Français", dir: "ltr" },
      // "Creole" alone could be Louisiana's, or Mauritius's.
      ht: { label: "Haitian Creole", native: "Kreyòl ayisyen", dir: "ltr" },
      bn: { label: "Bengali", native: "বাংলা", dir: "ltr" },
      ko: { label: "Korean", native: "한국어", dir: "ltr" },
    });
  });

  it("are written right to left when they are Yiddish or Arabic, and left to right otherwise", () => {
    expect(RTL_LANGS).toEqual(["yi", "ar"]);
    expect(TEN.filter((code) => SUPPORTED_LANGS[code as keyof typeof SUPPORTED_LANGS].dir === "rtl")).toEqual(["yi", "ar"]);
  });

  it.each(TEN)("%s gives the page its lang and dir attributes", async (lang) => {
    requestCookies.set(LANG_COOKIE, lang);

    expect(await getAppStrings()).toMatchObject({ lang, dir: lang === "yi" || lang === "ar" ? "rtl" : "ltr" });
  });

  it.each(TEN)("%s gives the audit log a date and time, whether or not this Node has the language", (lang) => {
    // Haitian Creole has no locale data in Node: Intl falls back to another locale instead
    // of throwing, and a date still comes out.
    const morning = newYorkTime(new Date("2026-12-20T14:05:00Z"), lang);
    const evening = newYorkTime(new Date("2027-03-02T23:40:00Z"), lang);

    expect(morning).not.toBe("");
    expect(evening).not.toBe("");
    expect(morning).not.toBe(evening);
  });
});

describe.each(ADDED)("the new language %s", (lang) => {
  it("can be chosen by a visitor who is not signed in, and is still chosen on the next request", async () => {
    const response = await setLanguage(apiRequest("/api/set-language", { body: { lang } }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, lang });
    expect(requestCookies.get(LANG_COOKIE)?.value).toBe(lang);
    expect(await getLang()).toBe(lang);
  });

  it("is saved on the unit that chooses it", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const neighbour = await createUnit(building.id);
    await signInAsUnit(unit);

    expect((await setLanguage(apiRequest("/api/set-language", { body: { lang } }))).status).toBe(200);

    expect(await prisma.unit.findUniqueOrThrow({ where: { id: unit.id }, select: { language: true } })).toEqual({ language: lang });
    expect(await prisma.unit.findUniqueOrThrow({ where: { id: neighbour.id }, select: { language: true } })).toEqual({ language: "en" });
  });

  it("can be chosen by an admin", async () => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    expect((await setLanguage(apiRequest("/api/set-language", { body: { lang } }))).status).toBe(200);
    expect(await getLang()).toBe(lang);
  });

  it("is the language of a post and of a comment written in it", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    await signInAsUnit(await createUnit(building.id));

    const posted = await createPostRoute(apiRequest("/api/posts", { body: { title: "Leak", sectionId: section.id, content: "Under the sink.", language: lang } }));
    expect(posted.status).toBe(200);
    const post = await prisma.post.findFirstOrThrow({ select: { id: true, language: true } });
    expect(post.language).toBe(lang);

    const commented = await createCommentRoute(apiRequest("/api/comments", { body: { postId: post.id, content: "Still leaking.", language: lang } }));
    expect(commented.status).toBe(200);
    expect(await prisma.comment.findFirstOrThrow({ select: { language: true } })).toEqual({ language: lang });
  });

  it("is a language a post can be asked for in", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    const unit = await createUnit(building.id);
    const post = await createPost(section, { unitId: unit.id, title: "Hallway light is out" });
    await signInAsUnit(unit);

    const response = await translate(apiRequest("/api/translate", { body: { toLang: lang, sourceType: "post_title", sourceId: post.id } }));

    // There is no translation key in the tests, so the text comes back as it is.
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ translated: "Hallway light is out" });
  });
});

describe.each(UNKNOWN)("the unknown language %j", (lang) => {
  it("cannot be chosen", async () => {
    const response = await setLanguage(apiRequest("/api/set-language", { body: { lang } }));

    expect(response.status).toBe(400);
    expect(requestCookies.has(LANG_COOKIE)).toBe(false);
  });

  it("is read as English when the cookie says it", async () => {
    requestCookies.set(LANG_COOKIE, lang);

    expect(await getLang()).toBe("en");
    expect(await getAppStrings()).toMatchObject({ lang: "en", dir: "ltr" });
  });

  it("is refused as the language of a post, of a comment and of a translation, and nothing is stored", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    const unit = await createUnit(building.id);
    const post = await createPost(section, { unitId: unit.id });
    await signInAsUnit(unit);
    const before = await everyRow();

    const responses = [
      await setLanguage(apiRequest("/api/set-language", { body: { lang } })),
      await createPostRoute(apiRequest("/api/posts", { body: { title: "Leak", sectionId: section.id, content: "Under the sink.", language: lang } })),
      await createCommentRoute(apiRequest("/api/comments", { body: { postId: post.id, content: "Still leaking.", language: lang } })),
      await translate(apiRequest("/api/translate", { body: { toLang: lang, sourceType: "post_title", sourceId: post.id } })),
    ];

    expect(responses.map((response) => response.status)).toEqual([400, 400, 400, 400]);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

// The list is kept once, in src/lib/languages.ts. The picker, the translation prompts and
// scripts/prewarm-translations.ts each had a list of their own, with their own names and
// their own idea of which languages are written right to left: a language added to one of
// them and not the others could be chosen and never translated, or translated under a
// different name.
describe("the list of languages", () => {
  const THE_FILE = "src/lib/languages.ts";
  const sourceFiles = ["src", "scripts"]
    .flatMap((folder) => (readdirSync(folder, { recursive: true }) as string[]).map((file) => `${folder}/${file}`))
    .filter((path) => /\.(ts|tsx)$/.test(path) && !path.startsWith("src/generated/"));
  const others = sourceFiles.filter((path) => path !== THE_FILE).map((path) => ({ path, text: readFileSync(path, "utf8") }));

  const codes = Object.keys(THE_LIST).join("|");
  // What a second list is made of: a language's own name, its English name as a value
  // ("English" is left out: it is an ordinary word in a prompt), or two codes in an array.
  const natives = Object.values(THE_LIST).map(({ native }) => native).filter((native) => native !== "English");
  const labels = Object.values(THE_LIST).map(({ label }) => label).filter((label) => label !== "English");
  const NAME_AS_A_VALUE = new RegExp(`["'\`](?:Simplified )?(?:${labels.join("|")})["'\`]`);
  const TWO_CODES = new RegExp(`\\[\\s*["'](?:${codes})["']\\s*,\\s*["'](?:${codes})["']`);

  it("is read by the files this test reads", () => {
    expect(sourceFiles).toContain(THE_FILE);
    expect(sourceFiles).toContain("src/components/language-picker.tsx");
    expect(sourceFiles).toContain("scripts/prewarm-translations.ts");
    expect(sourceFiles.length).toBeGreaterThan(100);
  });

  it("is written in one file: no other names a language or lists two codes", () => {
    const second = others
      .filter(({ text }) => natives.some((native) => text.includes(native)) || NAME_AS_A_VALUE.test(text) || TWO_CODES.test(text))
      .map(({ path }) => path);

    expect(second).toEqual([]);
  });

  it.each(["src/lib/i18n.ts", "src/components/language-picker.tsx", "scripts/prewarm-translations.ts"])("is what %s takes its languages from", (path) => {
    expect(readFileSync(path, "utf8")).toMatch(/from "(?:@\/lib|\.|\.\.\/src\/lib)\/languages(?:\.js)?";/);
  });

  it("is the one the rest of the app is given", () => {
    expect(SUPPORTED_LANGS).toBe(THE_LIST);
  });

  it("can be loaded in the browser: the file imports nothing", () => {
    // src/lib/i18n.ts loads the translation client and the database, which the picker, a
    // Client Component, cannot.
    expect(readFileSync(THE_FILE, "utf8")).not.toMatch(/^\s*import\s|\brequire\(/m);
  });
});
