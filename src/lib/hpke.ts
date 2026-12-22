// HPKE, RFC 9180, as far as the messages use it: one single-shot message (SealAuth and
// OpenAuth, section 6.1) in Auth mode, with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and
// AES-128-GCM. Names and labels are the RFC's, to be read next to it.
// docs/messages-threat-model.md says why this mode and this suite.
//
// Only Web Crypto does cryptography here. `subtle` is handed in: the browser's, or Node's in
// tests/b14-crypto.test.ts, which checks every step against the RFC's test vectors A.3.3.

// What Web Crypto takes: not memory that another thread could change.
export type Bytes = Uint8Array<ArrayBuffer>;

const MODE_AUTH = 0x02;
const KEM_ID = 0x0010; // DHKEM(P-256, HKDF-SHA256)
const KDF_ID = 0x0001; // HKDF-SHA256
const AEAD_ID = 0x0001; // AES-128-GCM

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;
/** The bytes of a public key (an uncompressed point), and so of `enc`. */
export const PUBLIC_KEY_BYTES = 65;
/** What AES-GCM adds to what it encrypts: its tag. */
export const TAG_BYTES = 16;
const HASH_BYTES = 32;

const utf8 = new TextEncoder();
const EMPTY: Bytes = new Uint8Array(0);

export function concat(...parts: Uint8Array[]): Bytes {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** I2OSP(number, 2): two bytes, the higher one first. */
const twoBytes = (number: number): Bytes => Uint8Array.of(number >> 8, number & 0xff);

const KEM_SUITE = concat(utf8.encode("KEM"), twoBytes(KEM_ID));
const HPKE_SUITE = concat(utf8.encode("HPKE"), twoBytes(KEM_ID), twoBytes(KDF_ID), twoBytes(AEAD_ID));

// ─── HKDF-SHA256, RFC 5869 ───────────────────────────────

// Web Crypto's own HKDF does both steps at once, and HPKE needs them apart.
async function hmac(subtle: SubtleCrypto, key: Bytes, data: Bytes): Promise<Bytes> {
  const hmacKey = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", hmacKey, data));
}

/** HKDF-Extract (RFC 5869, 2.2). No salt means 32 zero bytes, as it says there. */
export const extract = (subtle: SubtleCrypto, salt: Bytes, ikm: Bytes): Promise<Bytes> => hmac(subtle, salt.length > 0 ? salt : new Uint8Array(HASH_BYTES), ikm);

/** HKDF-Expand (RFC 5869, 2.3) for at most one block, T(1), which is all that is needed here. */
export async function expand(subtle: SubtleCrypto, prk: Bytes, info: Bytes, length: number): Promise<Bytes> {
  if (length > HASH_BYTES) throw new RangeError("One block of HKDF-Expand at most");
  return (await hmac(subtle, prk, concat(info, Uint8Array.of(0x01)))).slice(0, length);
}

// ─── Section 4: the labelled forms ───────────────────────

const VERSION = utf8.encode("HPKE-v1");

const labeledExtract = (subtle: SubtleCrypto, suite: Bytes, salt: Bytes, label: string, ikm: Bytes) =>
  extract(subtle, salt, concat(VERSION, suite, utf8.encode(label), ikm));

const labeledExpand = (subtle: SubtleCrypto, suite: Bytes, prk: Bytes, label: string, info: Bytes, length: number) =>
  expand(subtle, prk, concat(twoBytes(length), VERSION, suite, utf8.encode(label), info), length);

// ─── Section 4.1: the key encapsulation, DHKEM(P-256) ────

/** A private key that no script can read, with the bytes of its public key. */
export type KeyPair = { privateKey: CryptoKey; publicKey: Bytes };

/** A new key pair. The private key is not extractable: it can be used, and never read or sent. */
export async function newKeyPair(subtle: SubtleCrypto): Promise<KeyPair> {
  const { privateKey, publicKey } = await subtle.generateKey(P256, false, ["deriveBits"]);
  return { privateKey, publicKey: new Uint8Array(await subtle.exportKey("raw", publicKey)) };
}

/**
 * A public key somebody else sent, checked as section 7.1.4 asks: an uncompressed point (so
 * not the point at infinity, which is written otherwise) that is on the curve, which
 * importKey refuses to go without. Throws if it is not.
 */
export async function importPublicKey(subtle: SubtleCrypto, publicKey: Bytes): Promise<CryptoKey> {
  if (publicKey.length !== PUBLIC_KEY_BYTES || publicKey[0] !== 0x04) throw new TypeError("Not a public key");
  return subtle.importKey("raw", publicKey, P256, true, []);
}

/** DH(skX, pkY): for P-256 the x-coordinate, 32 bytes. */
async function dh(subtle: SubtleCrypto, privateKey: CryptoKey, publicKey: Bytes): Promise<Bytes> {
  return new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: await importPublicKey(subtle, publicKey) }, privateKey, 256));
}

async function extractAndExpand(subtle: SubtleCrypto, dhs: Bytes, kemContext: Bytes): Promise<Bytes> {
  const eaePrk = await labeledExtract(subtle, KEM_SUITE, EMPTY, "eae_prk", dhs);
  return labeledExpand(subtle, KEM_SUITE, eaePrk, "shared_secret", kemContext, 32);
}

/** AuthEncap(pkR, skS), with the ephemeral key pair handed in. `enc` is that pair's public key. */
export async function authEncap(subtle: SubtleCrypto, ephemeral: KeyPair, pkR: Bytes, sender: KeyPair): Promise<{ sharedSecret: Bytes; enc: Bytes }> {
  const enc = ephemeral.publicKey;
  const dhs = concat(await dh(subtle, ephemeral.privateKey, pkR), await dh(subtle, sender.privateKey, pkR));
  return { sharedSecret: await extractAndExpand(subtle, dhs, concat(enc, pkR, sender.publicKey)), enc };
}

/** AuthDecap(enc, skR, pkS): the same shared secret, if `enc` was made for this key by the holder of skS. */
export async function authDecap(subtle: SubtleCrypto, enc: Bytes, recipient: KeyPair, pkS: Bytes): Promise<Bytes> {
  const dhs = concat(await dh(subtle, recipient.privateKey, enc), await dh(subtle, recipient.privateKey, pkS));
  return extractAndExpand(subtle, dhs, concat(enc, recipient.publicKey, pkS));
}

// ─── Section 5.1: the key schedule, for mode_auth ────────

/** KeySchedule(mode_auth, shared_secret, info, "", ""). Everything it works out, for the tests; only the last two are used. */
export async function keySchedule(subtle: SubtleCrypto, sharedSecret: Bytes, info: Bytes) {
  const pskIdHash = await labeledExtract(subtle, HPKE_SUITE, EMPTY, "psk_id_hash", EMPTY);
  const infoHash = await labeledExtract(subtle, HPKE_SUITE, EMPTY, "info_hash", info);
  const context = concat(Uint8Array.of(MODE_AUTH), pskIdHash, infoHash);
  const secret = await labeledExtract(subtle, HPKE_SUITE, sharedSecret, "secret", EMPTY);
  return {
    context,
    secret,
    key: await labeledExpand(subtle, HPKE_SUITE, secret, "key", context, 16),
    baseNonce: await labeledExpand(subtle, HPKE_SUITE, secret, "base_nonce", context, 12),
  };
}

// ─── Section 6.1: one message ────────────────────────────

// One message for each key schedule, so its sequence number is 0 and its nonce is base_nonce itself.
async function aead(subtle: SubtleCrypto, use: "encrypt" | "decrypt", schedule: { key: Bytes; baseNonce: Bytes }, aad: Bytes, data: Bytes): Promise<Bytes> {
  const key = await subtle.importKey("raw", schedule.key, "AES-GCM", false, [use]);
  return new Uint8Array(await subtle[use]({ name: "AES-GCM", iv: schedule.baseNonce, additionalData: aad, tagLength: TAG_BYTES * 8 }, key, data));
}

/**
 * SealAuth with a given ephemeral key pair. For the test vectors, which come with theirs:
 * the same pair used twice would use a key and a nonce twice. Everything else calls sealAuth().
 */
export async function sealAuthWith(subtle: SubtleCrypto, ephemeral: KeyPair, pkR: Bytes, info: Bytes, aad: Bytes, plaintext: Bytes, sender: KeyPair): Promise<{ enc: Bytes; ciphertext: Bytes }> {
  const { sharedSecret, enc } = await authEncap(subtle, ephemeral, pkR, sender);
  return { enc, ciphertext: await aead(subtle, "encrypt", await keySchedule(subtle, sharedSecret, info), aad, plaintext) };
}

/** SealAuth(pkR, info, aad, pt, skS): `plaintext` for the holder of `pkR` alone, from the holder of `sender`. A new ephemeral key pair every time. */
export const sealAuth = async (subtle: SubtleCrypto, pkR: Bytes, info: Bytes, aad: Bytes, plaintext: Bytes, sender: KeyPair): Promise<{ enc: Bytes; ciphertext: Bytes }> =>
  sealAuthWith(subtle, await newKeyPair(subtle), pkR, info, aad, plaintext, sender);

/** OpenAuth(enc, skR, info, aad, ct, pkS). Throws unless every one of these is what SealAuth was given. */
export async function openAuth(subtle: SubtleCrypto, enc: Bytes, recipient: KeyPair, info: Bytes, aad: Bytes, ciphertext: Bytes, pkS: Bytes): Promise<Bytes> {
  const sharedSecret = await authDecap(subtle, enc, recipient, pkS);
  return aead(subtle, "decrypt", await keySchedule(subtle, sharedSecret, info), aad, ciphertext);
}
