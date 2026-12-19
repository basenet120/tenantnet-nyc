import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "crypto";
import { prisma } from "./db";

export const SUPPORTED_LANGS = {
  en: { label: "English", native: "English", dir: "ltr" },
  es: { label: "Spanish", native: "Español", dir: "ltr" },
  zh: { label: "Chinese", native: "中文", dir: "ltr" },
  ru: { label: "Russian", native: "Русский", dir: "ltr" },
  yi: { label: "Yiddish", native: "ייִדיש", dir: "rtl" },
  ar: { label: "Arabic", native: "العربية", dir: "rtl" },
} as const;

export type LangCode = keyof typeof SUPPORTED_LANGS;

/** True for the codes above and nothing else. `in` would also accept "constructor" or "toString". */
export function isSupportedLang(value: unknown): value is LangCode {
  return typeof value === "string" && Object.hasOwn(SUPPORTED_LANGS, value);
}

export const RTL_LANGS: LangCode[] = ["yi", "ar"];

export const LANG_COOKIE = "tn_lang";

function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.warn("[i18n] ANTHROPIC_API_KEY not set — translations unavailable");
    return null;
  }
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
}

function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

// Thinking is on by default for this model, so replies are read by block type,
// max_tokens leaves room for it, and "low" effort keeps short translations fast.
const TRANSLATION_MODEL = "claude-haiku-5-5";
const TRANSLATION_MAX_TOKENS = 16000;

/** The reply text, or null if the model declined or was cut off before finishing. */
function completedText(response: Anthropic.Message): string | null {
  if (response.stop_reason !== "end_turn") {
    console.error(`[i18n] Translation incomplete (stop_reason: ${response.stop_reason})`);
    return null;
  }
  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
  return text || null;
}

/**
 * Translate a single text string from one language to another.
 * Returns the translated text, or null on failure so callers never cache a miss.
 */
async function llmTranslate(
  text: string,
  fromLang: string,
  toLang: string,
): Promise<string | null> {
  const client = getClient();
  if (!client) return null;

  const fromName = SUPPORTED_LANGS[fromLang as LangCode]?.label ?? fromLang;
  const toName = SUPPORTED_LANGS[toLang as LangCode]?.label ?? toLang;

  try {
    const response = await client.messages.create({
      model: TRANSLATION_MODEL,
      max_tokens: TRANSLATION_MAX_TOKENS,
      output_config: { effort: "low" },
      messages: [
        {
          role: "user",
          content: `Translate the following text from ${fromName} to ${toName}.
Return ONLY the translated text, no explanations or quotes.
Keep proper nouns, unit numbers (e.g. "Unit 3B"), and technical terms unchanged.
Write natural, idiomatic ${toName}.

Text to translate:
${text}`,
        },
      ],
    });

    return completedText(response);
  } catch (err) {
    console.error("[i18n] Translation failed:", err);
    return null;
  }
}

/**
 * Translate a JSON object of UI strings from English to target language.
 * Returns translated object with same keys, or null on failure.
 */
const CHUNK_SIZE = 50; // Max keys per LLM call to stay within token limits

async function llmTranslateJsonChunk(
  strings: Record<string, string>,
  toLang: string,
): Promise<Record<string, string> | null> {
  const client = getClient();
  if (!client) return null;

  const toName = SUPPORTED_LANGS[toLang as LangCode]?.label ?? toLang;
  const isRtl = RTL_LANGS.includes(toLang as LangCode);

  try {
    const response = await client.messages.create({
      model: TRANSLATION_MODEL,
      max_tokens: TRANSLATION_MAX_TOKENS,
      output_config: { effort: "low" },
      messages: [
        {
          role: "user",
          content: `Translate the following JSON values from English to ${toName}.
Keep all JSON keys exactly as-is. Only translate the string values.
Write natural, idiomatic ${toName} for a software interface.
Brand names ("TENANTNET.NYC"), unit numbers ("Unit 3B"), and technical terms stay in English.
${isRtl ? "CRITICAL — RTL text rules: Do NOT insert invisible Unicode control characters (LRM, RLM). Do not reverse English brand names." : ""}
Return valid JSON only. No markdown fences, no explanation.

${JSON.stringify(strings, null, 2)}`,
        },
      ],
    });

    const text = completedText(response);
    if (text === null) return null;
    const raw = text.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
    const parsed = JSON.parse(raw);
    for (const k of Object.keys(strings)) {
      if (!parsed[k]) parsed[k] = strings[k];
    }
    return parsed;
  } catch (err) {
    console.error("[i18n] JSON translation chunk failed:", err);
    return null;
  }
}

async function llmTranslateJson(
  strings: Record<string, string>,
  toLang: string,
): Promise<Record<string, string> | null> {
  const keys = Object.keys(strings);

  // Small enough to translate in one call
  if (keys.length <= CHUNK_SIZE) {
    return llmTranslateJsonChunk(strings, toLang);
  }

  // Split into chunks and translate in parallel
  const chunks: Record<string, string>[] = [];
  for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
    const chunkKeys = keys.slice(i, i + CHUNK_SIZE);
    const chunk: Record<string, string> = {};
    for (const k of chunkKeys) chunk[k] = strings[k];
    chunks.push(chunk);
  }

  const results = await Promise.all(
    chunks.map((chunk) => llmTranslateJsonChunk(chunk, toLang)),
  );

  const merged: Record<string, string> = {};
  for (const result of results) {
    if (result === null) return null;
    Object.assign(merged, result);
  }
  // Backfill any missing keys
  for (const k of keys) {
    if (!merged[k]) merged[k] = strings[k];
  }
  return merged;
}

// ─── Cached content translation ──────────────────────────

// A failed translation is never stored, so it is retried later, but not on every
// request: the same text is left alone for a while on this instance.
const RETRY_AFTER_MS = 10 * 60 * 1000;
const recentFailures = new Map<string, number>();

function failedRecently(key: string): boolean {
  const failedAt = recentFailures.get(key);
  return failedAt !== undefined && Date.now() - failedAt < RETRY_AFTER_MS;
}

/**
 * Translate content with DB caching.
 * sourceType: "post_body", "post_title", "comment_body", "ui"
 * sourceId: post/comment ID or page name
 */
export async function translateCached(
  text: string,
  toLang: string,
  sourceType: string,
  sourceId: string,
): Promise<string> {
  if (toLang === "en") return text;
  if (!text.trim()) return text;

  const hash = hashContent(text);

  // Check cache
  const cached = await prisma.translation.findUnique({
    where: {
      lang_sourceType_sourceId_sourceHash: {
        lang: toLang,
        sourceType,
        sourceId,
        sourceHash: hash,
      },
    },
  });

  if (cached) return cached.content;

  // Generate translation; on failure show the source text and try again later
  const failureKey = `${toLang}:${sourceType}:${sourceId}:${hash}`;
  if (failedRecently(failureKey)) return text;
  const translated = await llmTranslate(text, "en", toLang);
  if (translated === null) {
    recentFailures.set(failureKey, Date.now());
    return text;
  }
  recentFailures.delete(failureKey);

  // Cache (upsert to handle race conditions)
  await prisma.translation.upsert({
    where: {
      lang_sourceType_sourceId_sourceHash: {
        lang: toLang,
        sourceType,
        sourceId,
        sourceHash: hash,
      },
    },
    update: {},
    create: {
      lang: toLang,
      sourceType,
      sourceId,
      sourceHash: hash,
      content: translated,
    },
  });

  return translated;
}

/**
 * Translate UI strings JSON with DB caching.
 */
export async function translateUiStrings(
  strings: Record<string, string>,
  toLang: string,
  page: string,
): Promise<Record<string, string>> {
  if (toLang === "en") return strings;

  const hash = hashContent(JSON.stringify(strings));

  const cached = await prisma.translation.findUnique({
    where: {
      lang_sourceType_sourceId_sourceHash: {
        lang: toLang,
        sourceType: "ui",
        sourceId: page,
        sourceHash: hash,
      },
    },
  });

  if (cached) {
    try {
      return JSON.parse(cached.content);
    } catch {
      // Corrupted cache, regenerate
    }
  }

  const failureKey = `${toLang}:ui:${page}:${hash}`;
  if (failedRecently(failureKey)) return strings;
  const translated = await llmTranslateJson(strings, toLang);
  if (translated === null) {
    recentFailures.set(failureKey, Date.now());
    return strings;
  }
  recentFailures.delete(failureKey);

  await prisma.translation.upsert({
    where: {
      lang_sourceType_sourceId_sourceHash: {
        lang: toLang,
        sourceType: "ui",
        sourceId: page,
        sourceHash: hash,
      },
    },
    // A row is already there when it did not parse (or another request has just stored
    // one): replace it, or a page that does not parse is translated again on every request.
    update: { content: JSON.stringify(translated) },
    create: {
      lang: toLang,
      sourceType: "ui",
      sourceId: page,
      sourceHash: hash,
      content: JSON.stringify(translated),
    },
  });

  return translated;
}

/**
 * Translate user-authored content to English for storage.
 * Called when a user writes in a non-English language.
 */
export async function translateToEnglish(
  text: string,
  fromLang: string,
): Promise<string> {
  if (fromLang === "en") return text;
  return (await llmTranslate(text, fromLang, "en")) ?? text;
}

/**
 * Get the English version of content (for DB storage).
 * Returns { original, english } where english is the translated version.
 */
export async function getEnglishContent(
  text: string,
  lang: string,
): Promise<{ original: string; english: string }> {
  if (lang === "en") return { original: text, english: text };
  const english = await translateToEnglish(text, lang);
  return { original: text, english };
}
