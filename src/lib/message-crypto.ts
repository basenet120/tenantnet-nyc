import { PUBLIC_KEY_BYTES, TAG_BYTES, openAuth, sealAuth, type Bytes, type KeyPair } from "./hpke";
import { MESSAGE_LIMITS } from "./message-limits";

// What the messages put into HPKE (./hpke.ts) and what they make of a public key. The
// protocol is docs/messages-threat-model.md, "The protocol"; this file is that section in
// code, and has no other rules. No database, no request, no storage: bytes in, bytes out.

const utf8 = new TextEncoder();
const NOTHING: Bytes = new Uint8Array(0);

/** The bytes of a sealed message: always the same number. */
export const SEALED_BYTES = MESSAGE_LIMITS.plaintextBytes + TAG_BYTES;

// ─── How bytes and ids travel ────────────────────────────

/** An id as crypto.randomUUID() writes one, and nothing that merely means the same. */
export const isMessageId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

export const toBase64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** The `length` bytes that `text` stands for, or null if it is not exactly what toBase64url() makes of them. */
export function fromBase64url(text: unknown, length: number): Bytes | null {
  if (typeof text !== "string" || text.length !== Math.ceil((length * 4) / 3) || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (letter) => letter.charCodeAt(0));
  // The last letter can hold bits that belong to no byte: written in one way only.
  return toBase64url(bytes) === text ? bytes : null;
}

// ─── What is locked: 3,072 bytes, whatever the text ──────

const TIME_AND_LENGTH = 10;

/** `text`, written at `at` (milliseconds since 1970), as the bytes that are encrypted. Throws if it does not fit. */
export function padded(text: string, at: number): Bytes {
  const body = utf8.encode(text);
  if (body.length === 0 || text.length > MESSAGE_LIMITS.text || body.length > MESSAGE_LIMITS.textBytes) throw new RangeError("Not the length of a message");
  const bytes = new Uint8Array(MESSAGE_LIMITS.plaintextBytes);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0, BigInt(at));
  view.setUint16(8, body.length);
  bytes.set(body, TIME_AND_LENGTH);
  return bytes;
}

/** What padded() was given, or null if these are not bytes it makes. */
export function unpadded(bytes: Bytes): { text: string; at: number } | null {
  if (bytes.length !== MESSAGE_LIMITS.plaintextBytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const end = TIME_AND_LENGTH + view.getUint16(8);
  if (end === TIME_AND_LENGTH || end > TIME_AND_LENGTH + MESSAGE_LIMITS.textBytes) return null;
  if (bytes.subarray(end).some((byte) => byte !== 0)) return null;
  try {
    // Refuses what is not UTF-8, and keeps a byte order mark that was written.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(TIME_AND_LENGTH, end));
    return { text, at: Number(view.getBigUint64(0)) };
  } catch {
    return null;
  }
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Whether a message that says it was written at `at` can be one the server still has. An
 * older one was deleted and is being shown again. Two days are left for clocks that are wrong.
 */
export const isPlausibleTime = (at: number, now: number): boolean => at > now - (MESSAGE_LIMITS.days + 2) * DAY && at < now + 2 * DAY;

// ─── One envelope ────────────────────────────────────────

/** A message on its way: its id, the account that wrote it and the account it is for. */
export type Course = { id: string; from: string; to: string };
/** A browser of an account, with its public key in base64url. */
export type Browser = { id: string; key: string };
/** A browser that holds its own private key. */
export type OwnBrowser = { id: string; keys: KeyPair };

const VERSION = "tenantnet messages v1";

/** The `info` of an envelope: six lines, each of one form, so that they can be read in one way only. */
export function infoOf(course: Course, writer: string, reader: string): Bytes {
  const ids = [course.id, course.from, course.to, writer, reader];
  if (!ids.every(isMessageId)) throw new TypeError("Not an id");
  return utf8.encode([VERSION, ...ids].join("\n"));
}

const publicKeyOf = (browser: Browser): Bytes => {
  const key = fromBase64url(browser.key, PUBLIC_KEY_BYTES);
  if (!key) throw new TypeError("Not a public key");
  return key;
};

export type Envelope = { enc: Bytes; sealed: Bytes };

/** Locks `plaintext` (what padded() made) for the browser `reader`, and for nobody else. */
export async function seal(subtle: SubtleCrypto, course: Course, writer: OwnBrowser, reader: Browser, plaintext: Bytes): Promise<Envelope> {
  const { enc, ciphertext } = await sealAuth(subtle, publicKeyOf(reader), infoOf(course, writer.id, reader.id), NOTHING, plaintext, writer.keys);
  return { enc, sealed: ciphertext };
}

/**
 * Opens an envelope that `writer` locked for `reader`, this browser. Null when anything
 * about it is not as it was written: the message, the direction, either account, either
 * browser, either key, one bit of the envelope; or when what it holds is not a message.
 */
export async function open(subtle: SubtleCrypto, course: Course, writer: Browser, reader: OwnBrowser, envelope: Envelope, now: number): Promise<{ text: string; at: number } | null> {
  try {
    const message = unpadded(await openAuth(subtle, envelope.enc, reader.keys, infoOf(course, writer.id, reader.id), NOTHING, envelope.sealed, publicKeyOf(writer)));
    return message && isPlausibleTime(message.at, now) ? message : null;
  } catch {
    return null;
  }
}

// ─── Numbers to compare ──────────────────────────────────

async function groups(subtle: SubtleCrypto, text: string, count: number): Promise<string[]> {
  const hash = new Uint8Array(await subtle.digest("SHA-256", utf8.encode(text)));
  return Array.from({ length: count }, (_, group) => {
    // Five bytes, the highest first: below 2^40, so a plain number holds them exactly.
    const number = hash.subarray(group * 5, group * 5 + 5).reduce((sum, byte) => sum * 256 + byte, 0);
    return String(number % 100_000).padStart(5, "0");
  });
}

/**
 * One side's half of a safety number: six groups of five digits, for the public keys of its
 * browsers and for nothing else. Ids are the site's to give, and it gives them when it has seen
 * the keys. With an id in here it could look for a true half and a false one that are the same,
 * by changing both: that takes the square root of the work of matching a half that stands still.
 */
export const halfNumber = async (subtle: SubtleCrypto, browsers: readonly Browser[]): Promise<string[]> =>
  groups(subtle, ["tenantnet messages number v1", ...browsers.map((browser) => toBase64url(publicKeyOf(browser))).sort()].join("\n"), 6);

/** The safety number of two accounts: twelve groups, the lower half first, so the same whichever of the two works it out. */
export async function safetyNumber(subtle: SubtleCrypto, ours: readonly Browser[], theirs: readonly Browser[]): Promise<string[]> {
  const halves = [await halfNumber(subtle, ours), await halfNumber(subtle, theirs)];
  return halves.sort((a, b) => (a.join() < b.join() ? -1 : 1)).flat();
}

/** Five digits to tell a household's browsers apart. A name, not a check: another key with the same five is found in a moment. */
export const browserName = async (subtle: SubtleCrypto, { id, key }: Browser): Promise<string> => (await groups(subtle, `tenantnet messages browser v1\n${id} ${key}`, 1))[0];
