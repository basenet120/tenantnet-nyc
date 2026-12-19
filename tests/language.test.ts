import { describe, expect, it } from "vitest";
import { POST as setLanguage } from "@/app/api/set-language/route";
import { getLang } from "@/lib/get-lang";
import { isSupportedLang, LANG_COOKIE } from "@/lib/i18n";
import { requestCookies } from "./helpers/cookies";
import { apiRequest } from "./helpers/request";

// Names every object has. `"constructor" in SUPPORTED_LANGS` is true, and a language that
// slips through is put into the translation prompt and paid for.
const INHERITED = ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"];

describe("a language code", () => {
  it("is one of the six the site has", () => {
    expect(["en", "es", "zh", "ru", "yi", "ar"].every(isSupportedLang)).toBe(true);
    expect([...INHERITED, "xx", "EN", "", undefined, null, 7, ["es"]].some(isSupportedLang)).toBe(false);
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
