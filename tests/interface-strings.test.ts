import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adminStrings, appStrings } from "@/i18n/strings";
import { auditWording } from "@/lib/audit-log";
import { prisma } from "@/lib/db";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { getAppStrings } from "@/lib/get-app-strings";
import { LANG_COOKIE } from "@/lib/i18n";
import { requestCookies } from "./helpers/cookies";

// The interface strings are kept in several files: app.en.json and one file per phase in
// app/, admin.en.json and one per phase in admin/. src/i18n/strings.ts puts them together.
// These tests read the files themselves, so they hold for whatever a phase adds to its own
// file, and no phase has to edit this one.

const GROUPS = [
  { group: "app", served: appStrings as Record<string, string>, serve: getAppStrings },
  { group: "admin", served: adminStrings as Record<string, string>, serve: getAdminStrings },
] as const;

const PHASE_FILE = /^b(\d+)-[a-z-]+\.en\.json$/;

/** The files of one group as they are on disk: the first file, then each phase's, in the order of the phases. */
function filesOf(group: string) {
  const phase = (file: string) => Number(PHASE_FILE.exec(file)?.[1]);
  const phaseFiles = readdirSync(`src/i18n/${group}`).sort((a, b) => phase(a) - phase(b));
  return [`src/i18n/${group}.en.json`, ...phaseFiles.map((file) => `src/i18n/${group}/${file}`)].map((path) => {
    const text = readFileSync(path, "utf8");
    return { path, text, strings: JSON.parse(text) as Record<string, unknown> };
  });
}

/** What the files hold, read one after the other. */
const onDisk = (group: string) => filesOf(group).flatMap(({ strings }) => Object.entries(strings));

/** The name a set of strings is stored under in `translations`, as translateUiStrings() makes it. */
const cacheKey = (strings: object) => createHash("sha256").update(JSON.stringify(strings)).digest("hex").slice(0, 16);

describe.each(GROUPS)("the $group strings", ({ group, served, serve }) => {
  it("are in files named for their phase", () => {
    const strays = readdirSync(`src/i18n/${group}`).filter((file) => !PHASE_FILE.test(file));

    expect(strays).toEqual([]);
  });

  it("have each key in one file, once", () => {
    const files = filesOf(group);
    // JSON.parse keeps the last of two equal keys and says nothing, so the text is read too.
    const written = files.flatMap(({ path, text }) => [...text.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((match) => ({ key: match[1], path })));
    const places = new Map<string, string[]>();
    for (const { key, path } of written) places.set(key, [...(places.get(key) ?? []), path]);

    expect([...places].filter(([, paths]) => paths.length > 1)).toEqual([]);
    // Every key was found in the text: the count is the same as what the files parse to.
    expect(written).toHaveLength(onDisk(group).length);
  });

  it("are all text", () => {
    expect(onDisk(group).filter(([, value]) => typeof value !== "string" || value === "")).toEqual([]);
  });

  it("are served whole: every file's strings, the first file's first and each phase's after it in order", () => {
    expect(Object.entries(served)).toEqual(onDisk(group));
  });

  it("reach the reader in English as they are in the files", async () => {
    const { strings, t } = await serve();

    expect(Object.entries(strings)).toEqual(onDisk(group));
    for (const [key, value] of onDisk(group)) expect(t(key as never)).toBe(value);
  });

  it(`reach a reader in another language from the translation stored for "${group}" under the hash of all of them`, async () => {
    const english = Object.fromEntries(onDisk(group));
    const translated = Object.fromEntries(Object.keys(english).map((key) => [key, `es:${key}`]));
    await prisma.translation.create({
      data: { lang: "es", sourceType: "ui", sourceId: group, sourceHash: cacheKey(english), content: JSON.stringify(translated) },
    });
    requestCookies.set(LANG_COOKIE, "es");

    const { strings } = await serve();

    // There is no translation key in the tests: anything but the stored row would be English.
    expect(strings).toEqual(translated);
    expect(await prisma.translation.count()).toBe(1);
  });
});

describe("a kind of audit log entry", () => {
  const strings = appStrings as Record<string, string>;
  const kinds = Object.keys(strings).filter((key) => key.startsWith("audit_kind_")).map((key) => key.slice("audit_kind_".length));

  it.each(kinds)("%s is worded from whichever file holds its strings, in English when the reader's language has none", (kind) => {
    const template = strings[`audit_detail_${kind}`];
    const names = [...(template ?? "").matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    const line = { id: "x", at: new Date(), kind, actorRole: "tenant_rep", details: Object.fromEntries(names.map((name) => [name, `<${name}>`])), post: null };

    expect(auditWording(line, strings)).toMatchObject({ action: strings[`audit_kind_${kind}`] });
    // A reader whose translation has no detail line for this kind is given the English one.
    expect(auditWording(line, {}).detail).toBe(template ? template.replace(/\{(\w+)\}/g, "<$1>") : null);
  });
});

describe("scripts/prewarm-translations.ts", () => {
  const script = readFileSync("scripts/prewarm-translations.ts", "utf8");

  it("translates the objects the app serves, under the names the app stores them by", () => {
    // A translation made from anything else is stored under a hash the app never asks for.
    expect(script).toMatch(/import \{ adminStrings, appStrings \} from "\.\.\/src\/i18n\/strings\.js";/);
    expect(script).toMatch(/\bapp: appStrings\b/);
    expect(script).toMatch(/\badmin: adminStrings\b/);
    expect(script).not.toMatch(/readdirSync|app\.en\.json|admin\.en\.json/);
  });
});
