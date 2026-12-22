import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TAG_BYTES, authDecap, authEncap, concat, expand, extract, importPublicKey, keySchedule, newKeyPair, openAuth, sealAuth, sealAuthWith, type Bytes, type KeyPair } from "@/lib/hpke";
import { SEALED_BYTES, browserName, fromBase64url, halfNumber, infoOf, isMessageId, isPlausibleTime, open, padded, safetyNumber, seal, toBase64url, unpadded, type Course, type Envelope, type OwnBrowser } from "@/lib/message-crypto";
import { MESSAGE_LIMITS } from "@/lib/message-limits";

// The cryptography of the messages: src/lib/hpke.ts against the vectors of the documents it
// follows, and src/lib/message-crypto.ts against docs/messages-threat-model.md. Node's Web
// Crypto stands in for the browser's.

const subtle = crypto.subtle;
const hex = (text: string): Bytes => Uint8Array.from(Buffer.from(text, "hex"));
const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const utf8 = new TextEncoder();
const NOTHING = hex("");

// ─── RFC 5869, appendix A: HKDF-SHA256 ───────────────────

const upTo = (from: number, to: number) => Uint8Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe("HKDF, against the vectors of RFC 5869", () => {
  // The RFC asks for more than one block. The first 32 bytes of its answer are the first block.
  it.each([
    ["A.1", hex("0b".repeat(22)), upTo(0x00, 0x0c), upTo(0xf0, 0xf9), "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5", "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"],
    ["A.2", upTo(0x00, 0x4f), upTo(0x60, 0xaf), upTo(0xb0, 0xff), "06a6b88c5853361a06104c9ceb35b45cef760014904671014a193f40c15fc244", "b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c"],
    ["A.3, no salt and no info", hex("0b".repeat(22)), NOTHING, NOTHING, "19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04", "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d"],
  ])("%s", async (_case, ikm, salt, info, prk, okm) => {
    expect(toHex(await extract(subtle, salt, ikm))).toBe(prk);
    expect(toHex(await expand(subtle, hex(prk), info, 32))).toBe(okm);
    expect(toHex(await expand(subtle, hex(prk), info, 12))).toBe(okm.slice(0, 24));
  });

  it("refuses to give more than the one block it can work out", async () => {
    await expect(expand(subtle, new Uint8Array(32), NOTHING, 33)).rejects.toThrow(RangeError);
  });
});

// ─── RFC 9180, appendix A.3.3 ────────────────────────────

// DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM in Auth mode, and its encryption with
// sequence number 0. Copied out of the RFC's text by a script, under the names it uses.
const RFC = {
  info: "4f6465206f6e2061204772656369616e2055726e",
  pkEm: "042224f3ea800f7ec55c03f29fc9865f6ee27004f818fcbdc6dc68932c1e52e15b79e264a98f2c535ef06745f3d308624414153b22c7332bc1e691cb4af4d53454",
  skEm: "6b8de0873aed0c1b2d09b8c7ed54cbf24fdf1dfc7a47fa501f918810642d7b91",
  pkRm: "04423e363e1cd54ce7b7573110ac121399acbc9ed815fae03b72ffbd4c18b01836835c5a09513f28fc971b7266cfde2e96afe84bb0f266920e82c4f53b36e1a78d",
  skRm: "d929ab4be2e59f6954d6bedd93e638f02d4046cef21115b00cdda2acb2a4440e",
  pkSm: "04a817a0902bf28e036d66add5d544cc3a0457eab150f104285df1e293b5c10eef8651213e43d9cd9086c80b309df22cf37609f58c1127f7607e85f210b2804f73",
  skSm: "1120ac99fb1fccc1e8230502d245719d1b217fe20505c7648795139d177f0de9",
  enc: "042224f3ea800f7ec55c03f29fc9865f6ee27004f818fcbdc6dc68932c1e52e15b79e264a98f2c535ef06745f3d308624414153b22c7332bc1e691cb4af4d53454",
  shared_secret: "d4aea336439aadf68f9348880aa358086f1480e7c167b6ef15453ba69b94b44f",
  key_schedule_context: "02b88d4e6d91759e65e87c470e8b9141113e9ad5f0c8ceefc1e088c82e6980500798e486f9c9c09c9b5c753ac72d6005de254c607d1b534ed11d493ae1c1d9ac85",
  secret: "fd0a93c7c6f6b1b0dd6a822d7b16f6c61c83d98ad88426df4613c3581a2319f1",
  key: "19aa8472b3fdc530392b0e54ca17c0f5",
  base_nonce: "b390052d26b67a5b8a8fcaa4",
  pt: "4265617574792069732074727574682c20747275746820626561757479",
  aad: "436f756e742d30",
  nonce: "b390052d26b67a5b8a8fcaa4",
  ct: "82ffc8c44760db691a07c5627e5fc2c08e7a86979ee79b494a17cc3405446ac2bdb8f265db4a099ed3289ffe19",
};

/** A key pair of the RFC. Web Crypto takes a private P-256 key as a JWK. */
async function pairOf(privateKey: string, publicKey: string): Promise<KeyPair> {
  const part = (bytes: string) => Buffer.from(bytes, "hex").toString("base64url");
  const jwk = { kty: "EC", crv: "P-256", d: part(privateKey), x: part(publicKey.slice(2, 66)), y: part(publicKey.slice(66)) };
  return { privateKey: await subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]), publicKey: hex(publicKey) };
}

describe("HPKE in Auth mode, against the vector of RFC 9180", () => {
  let ephemeral: KeyPair, recipient: KeyPair, sender: KeyPair;
  beforeAll(async () => {
    ephemeral = await pairOf(RFC.skEm, RFC.pkEm);
    recipient = await pairOf(RFC.skRm, RFC.pkRm);
    sender = await pairOf(RFC.skSm, RFC.pkSm);
  });

  it("AuthEncap and AuthDecap give its shared secret", async () => {
    const { sharedSecret, enc } = await authEncap(subtle, ephemeral, recipient.publicKey, sender);
    expect(toHex(sharedSecret)).toBe(RFC.shared_secret);
    expect(toHex(enc)).toBe(RFC.enc);
    expect(toHex(await authDecap(subtle, hex(RFC.enc), recipient, sender.publicKey))).toBe(RFC.shared_secret);
  });

  it("the key schedule gives its context, secret, key and nonce", async () => {
    const schedule = await keySchedule(subtle, hex(RFC.shared_secret), hex(RFC.info));
    expect(toHex(schedule.context)).toBe(RFC.key_schedule_context);
    expect(toHex(schedule.secret)).toBe(RFC.secret);
    expect(toHex(schedule.key)).toBe(RFC.key);
    expect(toHex(schedule.baseNonce)).toBe(RFC.base_nonce);
    // Sequence number 0: the nonce is the base nonce.
    expect(RFC.nonce).toBe(RFC.base_nonce);
  });

  it("SealAuth gives its ciphertext, and OpenAuth its plaintext", async () => {
    const sealed = await sealAuthWith(subtle, ephemeral, recipient.publicKey, hex(RFC.info), hex(RFC.aad), hex(RFC.pt), sender);
    expect(toHex(sealed.enc)).toBe(RFC.enc);
    expect(toHex(sealed.ciphertext)).toBe(RFC.ct);
    expect(toHex(await openAuth(subtle, hex(RFC.enc), recipient, hex(RFC.info), hex(RFC.aad), hex(RFC.ct), sender.publicKey))).toBe(RFC.pt);
  });

  it("has a way to choose the ephemeral key that nothing but this test uses", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !file.startsWith(join("generated", "prisma")));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => readFileSync(join("src", file), "utf8").includes("sealAuthWith"))).toEqual([join("lib", "hpke.ts")]);
  });
});

describe("a public key somebody sent", () => {
  it("is taken as an uncompressed point on the curve, and as nothing else", async () => {
    const { publicKey } = await newKeyPair(subtle);
    await expect(importPublicKey(subtle, publicKey)).resolves.toBeDefined();

    const changed = (at: number, value: number) => publicKey.with(at, value);
    const refused: [string, Bytes][] = [
      ["a point off the curve", changed(64, publicKey[64] ^ 1)],
      ["zeros", concat(Uint8Array.of(4), new Uint8Array(64))],
      ["a coordinate above the field", concat(Uint8Array.of(4), hex("ff".repeat(32)), publicKey.slice(33))],
      ["the point at infinity", Uint8Array.of(0)],
      // Node takes these two for the same point. Written in two ways, one key would be two.
      ["a compressed point", concat(Uint8Array.of(2 + (publicKey[64] & 1)), publicKey.slice(1, 33))],
      ["a hybrid point", changed(0, 6 + (publicKey[64] & 1))],
      ["nothing", NOTHING],
      ["one byte too many", concat(publicKey, Uint8Array.of(0))],
    ];
    for (const [what, bytes] of refused) await expect(importPublicKey(subtle, bytes), what).rejects.toThrow();
  });

  it("comes with a private key that no script can read", async () => {
    const { privateKey } = await newKeyPair(subtle);
    expect(privateKey.extractable).toBe(false);
    expect(privateKey.usages).toEqual(["deriveBits"]);
    for (const format of ["raw", "pkcs8", "jwk", "spki"] as const) await expect(subtle.exportKey(format as "raw", privateKey), format).rejects.toThrow();
  });
});

// ─── One envelope ────────────────────────────────────────

const NOW = Date.UTC(2026, 11, 21, 17, 5);
const uuid = (digit: string) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const course: Course = { id: uuid("a"), from: uuid("1"), to: uuid("2") };
const newBrowser = async (digit: string): Promise<OwnBrowser> => ({ id: uuid(digit), keys: await newKeyPair(subtle) });
const shown = ({ id, keys }: OwnBrowser) => ({ id, key: toBase64url(keys.publicKey) });

let writer: OwnBrowser, reader: OwnBrowser, stranger: OwnBrowser;
beforeAll(async () => {
  [writer, reader, stranger] = [await newBrowser("3"), await newBrowser("4"), await newBrowser("5")];
});

const sealText = (text: string, at = NOW, by = writer, to = reader, on = course) => seal(subtle, on, by, shown(to), padded(text, at));
const openAs = (envelope: Envelope, on: Course = course, by = shown(writer), as = reader, now = NOW) => open(subtle, on, by, as, envelope, now);

describe("one envelope", () => {
  it.each([
    ["one letter", "a"],
    ["several lines", "Tuesday, 7 pm.\nBring the letter."],
    ["Arabic, Yiddish, Bengali, Korean, Chinese", "مرحبا שכן প্রতিবেশী 이웃 邻居"],
    ["a joined emoji", "👩🏽‍🔧"],
    ["a NUL, a byte order mark and markup", "\uFEFF\0<b>x</b>"],
    ["the longest text there is", "邻".repeat(MESSAGE_LIMITS.text)],
  ])("opens as it was written: %s", async (_case, text) => {
    expect(await openAs(await sealText(text))).toEqual({ text, at: NOW });
  });

  it("is the same size whatever it holds, and never twice the same", async () => {
    const envelopes = await Promise.all(["a", "a", "b".repeat(500), "邻".repeat(1000)].map((text) => sealText(text)));
    for (const { enc, sealed } of envelopes) {
      expect(enc).toHaveLength(65);
      expect(sealed).toHaveLength(3088);
    }
    expect(SEALED_BYTES).toBe(3088);
    expect(new Set(envelopes.map(({ enc }) => toHex(enc))).size).toBe(4);
    expect(new Set(envelopes.map(({ sealed }) => toHex(sealed))).size).toBe(4);
  });

  // Every value an envelope depends on, changed alone.
  describe("does not open with one thing changed", () => {
    const flipped = (bytes: Bytes, at: number) => bytes.with(at, bytes[at] ^ 1);
    const cases: [string, (envelope: Envelope) => Promise<unknown> | unknown][] = [
      ["the message's id", (envelope) => openAs(envelope, { ...course, id: uuid("b") })],
      ["the account that wrote it", (envelope) => openAs(envelope, { ...course, from: uuid("6") })],
      ["the account it is for: another conversation", (envelope) => openAs(envelope, { ...course, to: uuid("6") })],
      ["the direction", (envelope) => openAs(envelope, { ...course, from: course.to, to: course.from })],
      ["the writer's browser", (envelope) => openAs(envelope, course, { ...shown(writer), id: uuid("6") })],
      ["the writer's key", (envelope) => openAs(envelope, course, { ...shown(stranger), id: writer.id })],
      ["the reader's browser", (envelope) => openAs(envelope, course, shown(writer), { ...reader, id: uuid("6") })],
      ["the reader's key", (envelope) => openAs(envelope, course, shown(writer), { ...stranger, id: reader.id })],
      ["the first byte of enc", ({ enc, sealed }) => openAs({ enc: flipped(enc, 0), sealed })],
      ["the last byte of enc", ({ enc, sealed }) => openAs({ enc: flipped(enc, 64), sealed })],
      ["enc: another key, a valid one", ({ sealed }) => openAs({ enc: stranger.keys.publicKey, sealed })],
      ["the first byte of the text", ({ enc, sealed }) => openAs({ enc, sealed: flipped(sealed, 0) })],
      ["a byte of the padding", ({ enc, sealed }) => openAs({ enc, sealed: flipped(sealed, 3000) })],
      ["the last byte of the tag", ({ enc, sealed }) => openAs({ enc, sealed: flipped(sealed, SEALED_BYTES - 1) })],
      ["its end cut off", ({ enc, sealed }) => openAs({ enc, sealed: sealed.slice(0, -1) })],
      ["a byte added", ({ enc, sealed }) => openAs({ enc, sealed: concat(sealed, Uint8Array.of(0)) })],
      ["enc from another envelope of the same message", async ({ sealed }) => openAs({ enc: (await sealText("Hello")).enc, sealed })],
    ];

    it.each(cases)("%s", async (_what, changed) => {
      const envelope = await sealText("Hello");
      expect(await openAs(envelope)).toEqual({ text: "Hello", at: NOW });
      expect(await changed(envelope)).toBeNull();
    });
  });

  it("does not open when it was made for another version of the protocol", async () => {
    const other = utf8.encode(new TextDecoder().decode(infoOf(course, writer.id, reader.id)).replace("v1", "v2"));
    const { enc, ciphertext } = await sealAuth(subtle, reader.keys.publicKey, other, NOTHING, padded("Hello", NOW), writer.keys);
    expect(await openAs({ enc, sealed: ciphertext })).toBeNull();
  });

  it("cannot be written by a third browser in the writer's name, to anyone", async () => {
    // Somebody with keys of their own, another reader of the same message included, says that `writer` wrote this.
    for (const forger of [stranger, { ...writer, keys: stranger.keys }]) expect(await openAs(await sealText("Forged", NOW, forger))).toBeNull();
  });

  // What docs/messages-threat-model.md says it lacks, and why it can be denied: the reader's
  // private key makes an envelope that the reader's browser takes for the writer's.
  it("can be made by the reader in the writer's name: no proof for others, and a forgery for whoever steals that key", async () => {
    const ephemeral = await newKeyPair(subtle);
    const sharedSecret = await authDecap(subtle, ephemeral.publicKey, reader.keys, writer.keys.publicKey);
    const { key, baseNonce } = await keySchedule(subtle, sharedSecret, infoOf(course, writer.id, reader.id));
    const aesKey = await subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: baseNonce }, aesKey, padded("Never said", NOW)));

    expect(await openAs({ enc: ephemeral.publicKey, sealed })).toEqual({ text: "Never said", at: NOW });
    // It works on the holder of that key alone, not on another browser.
    expect(await openAs({ enc: ephemeral.publicKey, sealed }, course, shown(writer), stranger)).toBeNull();
  });

  it("is not opened once it says it is older than what is kept, or from the future", async () => {
    const day = 24 * 60 * 60 * 1000;
    const envelope = await sealText("Hello");
    for (const [now, opens] of [[NOW + 31 * day, true], [NOW + 33 * day, false], [NOW - day, true], [NOW - 3 * day, false]] as const) {
      expect(await openAs(envelope, course, shown(writer), reader, now) !== null, new Date(now).toISOString()).toBe(opens);
    }
    expect(isPlausibleTime(0, NOW)).toBe(false);
  });

  it("never uses a key, a nonce or an ephemeral key twice, over 400 envelopes with the same keys and the same text", async () => {
    const keys: string[] = [];
    const nonces: string[] = [];
    const watched = {
      importKey: vi.fn((...args: Parameters<typeof subtle.importKey>) => {
        if (args[2] === "AES-GCM") keys.push(toHex(args[1] as Uint8Array));
        return subtle.importKey(...args);
      }),
      encrypt: vi.fn((...args: Parameters<typeof subtle.encrypt>) => {
        nonces.push(toHex((args[0] as AesGcmParams).iv as Uint8Array));
        return subtle.encrypt(...args);
      }),
      generateKey: subtle.generateKey.bind(subtle),
      exportKey: subtle.exportKey.bind(subtle),
      deriveBits: subtle.deriveBits.bind(subtle),
      sign: subtle.sign.bind(subtle),
    } as unknown as SubtleCrypto;

    const plaintext = padded("The same text", NOW);
    const encs = await Promise.all(Array.from({ length: 400 }, async () => toHex((await seal(watched, course, writer, shown(reader), plaintext)).enc)));
    for (const values of [keys, nonces, encs]) {
      expect(values).toHaveLength(400);
      expect(new Set(values).size).toBe(400);
    }
  });
});

// ─── What is locked ──────────────────────────────────────

describe("the 3,072 bytes that are locked", () => {
  it("are the time, the length, the text and zeros, as the protocol says", () => {
    const bytes = padded("é!", 0x0102030405);
    expect(toHex(bytes.slice(0, 14))).toBe("0000000102030405" + "0003" + "c3a921" + "00");
    expect(bytes).toHaveLength(3072);
    expect(bytes.subarray(13).every((byte) => byte === 0)).toBe(true);
  });

  it("hold no empty text and none that is too long", () => {
    expect(() => padded("", NOW)).toThrow(RangeError);
    expect(() => padded("a".repeat(MESSAGE_LIMITS.text + 1), NOW)).toThrow(RangeError);
    // 1,000 characters, each of the longest kind for its length: exactly what fits.
    expect(unpadded(padded("邻".repeat(1000), NOW))?.text).toHaveLength(1000);
    // Half an emoji is written as the character for "unknown", three bytes long.
    expect(unpadded(padded("\ud83d".repeat(1000), NOW))?.text).toBe("\ufffd".repeat(1000));
  });

  it("are read back only in the form they are written in", () => {
    const good = padded("Hello", NOW);
    const refused: [string, Bytes][] = [
      ["another size", good.slice(1)],
      ["a length of 0", good.with(9, 0)],
      ["a length above 3,000", good.with(8, 0x0b).with(9, 0xb9)],
      ["something after the text", good.with(3071, 1)],
      ["a length shorter than the text", good.with(9, 4)],
      ["text that is not UTF-8", good.with(10, 0xff)],
    ];
    expect(unpadded(good)).toEqual({ text: "Hello", at: NOW });
    for (const [what, bytes] of refused) expect(unpadded(bytes), what).toBeNull();
  });
});

describe("how it travels", () => {
  it("reads base64url in the one way it is written", () => {
    const bytes = Uint8Array.of(0xfb, 0xff, 0x00, 0x10);
    expect(toBase64url(bytes)).toBe("-_8AEA");
    expect(fromBase64url("-_8AEA", 4)).toEqual(bytes);
    for (const [what, text] of [["padded", "-_8AEA=="], ["of another alphabet", "+/8AEA"], ["with bits left over", "-_8AEB"], ["too short", "-_8AE"], ["too long", "-_8AEAA"], ["with a line break", "-_8AE\n"], ["not text", 7], ["missing", undefined]] as const) {
      expect(fromBase64url(text, 4), what).toBeNull();
    }
  });

  it("takes an id in the one form crypto.randomUUID() writes", () => {
    expect(isMessageId(crypto.randomUUID())).toBe(true);
    for (const id of [uuid("a").toUpperCase(), `${uuid("a")}\n`, ` ${uuid("a")}`, uuid("a").replaceAll("-", ""), "", null, 1, [uuid("a")]]) expect(isMessageId(id), JSON.stringify(id)).toBe(false);
  });

  it("binds the version, the message, the direction and both browsers, a line each", () => {
    expect(new TextDecoder().decode(infoOf(course, writer.id, reader.id))).toBe(["tenantnet messages v1", course.id, course.from, course.to, writer.id, reader.id].join("\n"));
    // Anything but an id could hold a line of its own.
    expect(() => infoOf({ ...course, from: `${uuid("1")}\n${uuid("1")}` }, writer.id, reader.id)).toThrow(TypeError);
  });
});

// ─── The numbers two people compare ──────────────────────

describe("the safety number", () => {
  const browsers = (count: number) => Promise.all(Array.from({ length: count }, async (_, index) => shown(await newBrowser(String(6 + index)))));

  it("is what the protocol says, worked out here a second time", async () => {
    const [ours, theirs] = [await browsers(2), await browsers(1)];
    const half = (side: typeof ours) => {
      const lines = ["tenantnet messages number v1", ...side.map(({ key }) => key).sort()];
      const hash = createHash("sha256").update(lines.join("\n")).digest();
      return [0, 5, 10, 15, 20, 25].map((at) => (BigInt(`0x${hash.subarray(at, at + 5).toString("hex")}`) % BigInt(100_000)).toString().padStart(5, "0"));
    };
    expect(await halfNumber(subtle, ours)).toEqual(half(ours));
    const [first, second] = [half(ours).join(" "), half(theirs).join(" ")].sort();
    expect((await safetyNumber(subtle, ours, theirs)).join(" ")).toBe(`${first} ${second}`);
  });

  it("is the same on both screens, whatever order the browsers come in", async () => {
    // Several pairs, so that the smaller half is now the one's and now the other's.
    for (let pair = 0; pair < 8; pair++) {
      const [ours, theirs] = [await browsers(3), await browsers(2)];
      const number = await safetyNumber(subtle, ours, theirs);
      expect(number).toHaveLength(12);
      for (const group of number) expect(group).toMatch(/^[0-9]{5}$/);
      expect(await safetyNumber(subtle, [...theirs].reverse(), [...ours].reverse())).toEqual(number);
    }
  });

  it("changes with a browser added, removed or given another key, on either side", async () => {
    const [ours, theirs, [added]] = [await browsers(2), await browsers(2), await browsers(1)];
    const number = (await safetyNumber(subtle, ours, theirs)).join(" ");
    const variants = [
      [[...ours, added], theirs],
      [ours, [...theirs, added]],
      [ours, theirs.slice(1)],
      [ours, [theirs[0], { ...theirs[1], key: added.key }]],
    ];
    for (const [a, b] of variants) expect((await safetyNumber(subtle, a, b)).join(" ")).not.toBe(number);
  });

  // Whoever runs the site hands out the ids, and does it when it has seen the keys. With an id in
  // the number it could try ids for the true keys and for its own until two numbers are the same.
  it("is made of the keys, and of nothing the site chooses", async () => {
    const [ours, theirs] = [await browsers(2), await browsers(2)];
    const renamed = (side: typeof ours) => side.map(({ key }) => ({ id: crypto.randomUUID(), key }));
    expect(await safetyNumber(subtle, renamed(ours), renamed(theirs))).toEqual(await safetyNumber(subtle, ours, theirs));
  });

  it("is not worked out from what is no key: two of them in one text would count like two browsers", async () => {
    const [one, other] = await browsers(2);
    for (const key of [`${one.key}\n${other.key}`, `${one.key} `, "", one.key.slice(1)]) await expect(halfNumber(subtle, [{ id: one.id, key }]), JSON.stringify(key.length)).rejects.toThrow(TypeError);
  });

  it("names a browser by five digits, always the same ones", async () => {
    const browser = shown(await newBrowser("3"));
    const name = await browserName(subtle, browser);
    expect(name).toMatch(/^[0-9]{5}$/);
    expect(await browserName(subtle, { ...browser })).toBe(name);
  });
});

it("the sizes add up to what the protocol says", () => {
  expect(MESSAGE_LIMITS.textBytes).toBe(3 * MESSAGE_LIMITS.text);
  expect(MESSAGE_LIMITS.textBytes + 10).toBeLessThanOrEqual(MESSAGE_LIMITS.plaintextBytes);
  expect(SEALED_BYTES).toBe(MESSAGE_LIMITS.plaintextBytes + TAG_BYTES);
});
