import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { translateCached, translateToEnglish, translateUiStrings } from "@/lib/i18n";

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
