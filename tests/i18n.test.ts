import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { translateCached, translateToEnglish, translateUiStrings } from "@/lib/i18n";
import { KEEP_PLACEHOLDERS } from "@/lib/ui-translation";

// No request leaves the machine: the Claude client is replaced by `create`.
const create = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create };
  },
}));

/** A reply shaped like the current models': a thinking block, then the text. */
const reply = (text: string, stop_reason = "end_turn") => ({
  stop_reason,
  content: [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "text", text },
  ],
});

const storedTranslations = () => prisma.translation.findMany();

/** What the model was asked, one text per request. */
const prompts = (): string[] => create.mock.calls.map(([request]) => request.messages[0].content);

// The name each language is given in a prompt. The four added in B13 are the ones to
// watch: "Creole" alone is not a language, and a code ("ht") is not a name.
const NAMES = [
  ["es", "Spanish"],
  ["zh", "Chinese"],
  ["ru", "Russian"],
  ["yi", "Yiddish"],
  ["ar", "Arabic"],
  ["fr", "French"],
  ["ht", "Haitian Creole"],
  ["bn", "Bengali"],
  ["ko", "Korean"],
] as const;

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("translateCached", () => {
  it("reads the text of a reply that starts with a thinking block, and stores it", async () => {
    create.mockResolvedValue(reply("Hola"));

    expect(await translateCached("Hello", "es", "post_title", "post-1")).toBe("Hola");
    expect(await storedTranslations()).toMatchObject([
      { lang: "es", sourceType: "post_title", sourceId: "post-1", content: "Hola" },
    ]);
  });

  it("asks the model once, then serves the stored translation", async () => {
    create.mockResolvedValue(reply("Hola"));

    await translateCached("Hello again", "es", "post_title", "post-2");
    await translateCached("Hello again", "es", "post_title", "post-2");

    expect(create).toHaveBeenCalledTimes(1);
  });

  it("translates again when the source text changes", async () => {
    create.mockResolvedValueOnce(reply("Hola")).mockResolvedValueOnce(reply("Adiós"));

    expect(await translateCached("Hello", "es", "post_title", "post-3")).toBe("Hola");
    expect(await translateCached("Goodbye", "es", "post_title", "post-3")).toBe("Adiós");
  });

  it("returns English as it is, without asking the model", async () => {
    expect(await translateCached("Hello", "en", "post_title", "post-4")).toBe("Hello");
    expect(create).not.toHaveBeenCalled();
  });

  it("shows the source text when there is no API key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");

    expect(await translateCached("Hello", "es", "post_title", "post-5")).toBe("Hello");
    expect(create).not.toHaveBeenCalled();
    expect(await storedTranslations()).toEqual([]);
  });

  it.each(["refusal", "max_tokens"])("shows the source text and stores nothing when the reply stops with %s", async (stopReason) => {
    create.mockResolvedValue(reply("Lo siento, no puedo", stopReason));

    expect(await translateCached("Hello", "es", "post_title", `post-${stopReason}`)).toBe("Hello");
    expect(await storedTranslations()).toEqual([]);
  });

  it("shows the source text and stores nothing when the request fails", async () => {
    create.mockRejectedValue(new Error("overloaded"));

    expect(await translateCached("Hello", "es", "post_title", "post-6")).toBe("Hello");
    expect(await storedTranslations()).toEqual([]);
  });

  it("waits ten minutes before asking again about a text that failed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    create.mockResolvedValueOnce(reply("", "refusal")).mockResolvedValue(reply("Hola"));
    const translate = () => translateCached("Hello", "es", "post_title", "post-7");

    expect(await translate()).toBe("Hello");
    vi.advanceTimersByTime(9 * 60 * 1000);
    expect(await translate()).toBe("Hello");
    expect(create).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(await translate()).toBe("Hola");
    expect(create).toHaveBeenCalledTimes(2);
  });
});

describe("translateUiStrings", () => {
  it("stores a translated page and reuses it", async () => {
    create.mockResolvedValue(reply('{"save":"Guardar","cancel":"Cancelar"}'));
    const strings = { save: "Save", cancel: "Cancel" };

    expect(await translateUiStrings(strings, "es", "page-1")).toEqual({ save: "Guardar", cancel: "Cancelar" });
    expect(await translateUiStrings(strings, "es", "page-1")).toEqual({ save: "Guardar", cancel: "Cancelar" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("accepts a reply wrapped in a code fence", async () => {
    create.mockResolvedValue(reply('```json\n{"save":"Guardar"}\n```'));

    expect(await translateUiStrings({ save: "Save" }, "es", "page-2")).toEqual({ save: "Guardar" });
  });

  it("keeps the English string for a key the model left out", async () => {
    create.mockResolvedValue(reply('{"save":"Guardar"}'));

    expect(await translateUiStrings({ save: "Save", cancel: "Cancel" }, "es", "page-3")).toEqual({
      save: "Guardar",
      cancel: "Cancel",
    });
  });

  it("replaces a stored page that is not JSON, instead of translating it again on every request", async () => {
    // /api/translate used to store whatever it was sent under any id, a page's included.
    const strings = { save: "Save" };
    const sourceHash = createHash("sha256").update(JSON.stringify(strings)).digest("hex").slice(0, 16);
    await prisma.translation.create({ data: { lang: "es", sourceType: "ui", sourceId: "page-5", sourceHash, content: "not JSON {" } });
    create.mockResolvedValue(reply('{"save":"Guardar"}'));

    expect(await translateUiStrings(strings, "es", "page-5")).toEqual({ save: "Guardar" });
    expect(await translateUiStrings(strings, "es", "page-5")).toEqual({ save: "Guardar" });

    expect(create).toHaveBeenCalledTimes(1);
    expect(await storedTranslations()).toMatchObject([{ sourceId: "page-5", content: '{"save":"Guardar"}' }]);
  });

  it("keeps the whole page in English, and stores nothing, when one part of it fails", async () => {
    // 60 strings are sent as two requests; the second one is refused.
    const strings = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`key${i}`, `English ${i}`]));
    create.mockImplementation(async ({ messages }: { messages: { content: string }[] }) =>
      messages[0].content.includes('"key59"') ? reply("", "refusal") : reply('{"key0":"Español 0"}'),
    );

    expect(await translateUiStrings(strings, "es", "page-4")).toEqual(strings);
    expect(create).toHaveBeenCalledTimes(2);
    expect(await storedTranslations()).toEqual([]);
  });
});

describe("a language's name in the prompt", () => {
  it.each(NAMES)("%s is called %s when a post is translated into it", async (lang, name) => {
    create.mockResolvedValue(reply("…"));

    await translateCached("Hello", lang, "post_title", `post-name-${lang}`);

    expect(prompts()).toHaveLength(1);
    expect(prompts()[0]).toContain(`from English to ${name}.`);
    expect(prompts()[0]).toContain(`idiomatic ${name}.`);
  });

  it.each(NAMES)("%s is called %s when a post written in it is translated into English", async (lang, name) => {
    create.mockResolvedValue(reply("Hello"));

    await translateToEnglish("…", lang);

    expect(prompts()[0]).toContain(`from ${name} to English.`);
  });

  it.each(NAMES)("%s is called %s when the interface is translated into it", async (lang, name) => {
    create.mockResolvedValue(reply('{"save":"…"}'));

    await translateUiStrings({ save: "Save" }, lang, `page-name-${lang}`);

    expect(prompts()).toHaveLength(1);
    expect(prompts()[0]).toContain(`from English to ${name}.`);
    expect(prompts()[0]).toContain(`idiomatic ${name} for a software interface.`);
  });

  it.each(NAMES)("%s is given the rules for right-to-left text only when it is written that way", async (lang) => {
    create.mockResolvedValue(reply('{"save":"…"}'));

    await translateUiStrings({ save: "Save" }, lang, `page-rtl-${lang}`);

    expect(prompts()[0].includes("RTL text rules")).toBe(lang === "yi" || lang === "ar");
  });
});

// Some interface strings carry a name in braces that the code fills in: "{author}" in the
// audit log's detail lines, "{status}" in a toast. A translation that has lost one shows a
// sentence with a hole in it, and one that has translated the name shows the braces.
describe("placeholders in interface strings", () => {
  const strings = {
    moved: "Moved from {from} to {to}",
    by: "Posted by {author}",
    page: "Page {page}",
    count: "{count} posts",
    save: "Save",
  };

  it("are named in the prompt, with the instruction to keep each one exactly as written", async () => {
    create.mockResolvedValue(reply("{}"));

    await translateUiStrings(strings, "ko", "page-placeholders-1");

    expect(KEEP_PLACEHOLDERS).toMatch(/curly braces/);
    expect(KEEP_PLACEHOLDERS).toMatch(/exactly as written/);
    expect(prompts()[0]).toContain(KEEP_PLACEHOLDERS);
  });

  it("are kept wherever the sentence puts them", async () => {
    const korean = { moved: "{to}(으)로 이동 ({from}에서)", by: "{author} 님이 게시", page: "{page}쪽", count: "게시물 {count}개", save: "저장" };
    create.mockResolvedValue(reply(JSON.stringify(korean)));

    expect(await translateUiStrings(strings, "ko", "page-placeholders-2")).toEqual(korean);
  });

  it("put a string back into English when the translation lost, renamed or added one, and leave the others translated", async () => {
    create.mockResolvedValue(
      reply(
        JSON.stringify({
          moved: "Déplacé vers {to}", // lost {from}
          by: "Publié par {auteur}", // renamed {author}
          page: "Page {page} sur {total}", // added {total}
          count: "{count} publications",
          save: "Enregistrer",
        }),
      ),
    );
    const served = { moved: strings.moved, by: strings.by, page: strings.page, count: "{count} publications", save: "Enregistrer" };

    expect(await translateUiStrings(strings, "fr", "page-placeholders-3")).toEqual(served);
    // What is stored is what was served: the next reader gets the same page without the model.
    expect(await storedTranslations()).toMatchObject([{ lang: "fr", sourceId: "page-placeholders-3", content: JSON.stringify(served) }]);
    expect(await translateUiStrings(strings, "fr", "page-placeholders-3")).toEqual(served);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a placeholder used twice where English has it once", "{count} {count} পোস্ট"],
    ["a placeholder with a space inside the braces", "{ count } পোস্ট"],
    ["a placeholder in other brackets", "(count) পোস্ট"],
    ["a placeholder in capitals", "{COUNT} পোস্ট"],
    ["a value that is not text", { count: 3 }],
    ["an empty value", ""],
  ])("put a string back into English for %s", async (_, value) => {
    create.mockResolvedValue(reply(JSON.stringify({ ...strings, count: value })));

    expect(await translateUiStrings(strings, "bn", `page-placeholders-${_}`)).toEqual(strings);
  });

  it("put a string back into English when the translation gave braces to one that has none", async () => {
    create.mockResolvedValue(reply('{"save":"Sove {name}"}'));

    expect(await translateUiStrings({ save: "Save" }, "ht", "page-placeholders-4")).toEqual({ save: "Save" });
  });

  it("are checked in every part of a page that is sent as several requests", async () => {
    // 60 strings are two requests. The model renames the placeholder of the last string of each.
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`key${i}`, `Unit {unit} ${i}`]));
    create.mockImplementation(async ({ messages }: { messages: { content: string }[] }) => {
      const sent = JSON.parse(messages[0].content.slice(messages[0].content.indexOf("\n{") + 1)) as Record<string, string>;
      const last = Object.keys(sent).at(-1);
      return reply(JSON.stringify(Object.fromEntries(Object.entries(sent).map(([key, text]) => [key, key === last ? "Inite {inite}" : text.replace("Unit", "Inite")]))));
    });

    const served = await translateUiStrings(many, "ht", "page-placeholders-5");

    expect(create).toHaveBeenCalledTimes(2);
    expect(Object.keys(served)).toEqual(Object.keys(many));
    expect(Object.entries(served).filter(([, text]) => !text.startsWith("Inite {unit}"))).toEqual([
      ["key49", "Unit {unit} 49"],
      ["key59", "Unit {unit} 59"],
    ]);
  });

  it("leave a page untranslated, and store nothing, when the reply is JSON but not a set of strings", async () => {
    create.mockResolvedValue(reply('["Enregistrer"]'));

    expect(await translateUiStrings({ save: "Save" }, "fr", "page-placeholders-6")).toEqual({ save: "Save" });
    expect(await storedTranslations()).toEqual([]);
  });

  it("serve only the page's own keys, in the page's order", async () => {
    create.mockResolvedValue(reply('{"extra":"Extra","cancel":"Annuler","save":"Enregistrer"}'));

    const served = await translateUiStrings({ save: "Save", cancel: "Cancel" }, "fr", "page-placeholders-7");

    expect(Object.entries(served)).toEqual([
      ["save", "Enregistrer"],
      ["cancel", "Annuler"],
    ]);
  });
});

describe("translateToEnglish", () => {
  it("returns the translation", async () => {
    create.mockResolvedValue(reply("The heating is broken"));

    expect(await translateToEnglish("La calefacción está rota", "es")).toBe("The heating is broken");
  });

  it("falls back to what the tenant wrote when translation fails", async () => {
    create.mockResolvedValue(reply("", "refusal"));

    expect(await translateToEnglish("La calefacción está rota", "es")).toBe("La calefacción está rota");
  });
});
