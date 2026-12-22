import { expect } from "vitest";
import { POST } from "@/app/api/messages/route";
import type { Prisma } from "@/generated/prisma/client";
import { getSession } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { newKeyPair } from "@/lib/hpke";
import { Refused, messageClient, type Reason, type View } from "@/lib/message-client";
import { SEALED_BYTES, fromBase64url, toBase64url } from "@/lib/message-crypto";
import { MESSAGES_API } from "@/lib/message-limits";
import type { Kept, MessageStore } from "@/lib/message-store";
import { askerOf, messageTag, type Asker, type Look } from "@/lib/messages";
import { passwordHashFor } from "./accounts";
import { requestCookies } from "./cookies";
import { createAdmin, createUnit } from "./factories";
import { NOT_FOUND } from "./page";
import { apiRequest } from "./request";
import { signInAsAdmin, signInAsUnit } from "./session";

// Messages, as the page writes and reads them: a browser here has a session, a storage and a
// clock of its own, and runs src/lib/message-client.ts against the real route. Only what no
// test in Node reaches is replaced: IndexedDB (src/lib/message-store.ts), by a Map.
//
// A test file that uses this calls cheapPasswordHashing() from ./accounts at its top.
// All browsers share the one jar of cookies in ./cookies: requests of two different browsers
// are made one after the other, never with Promise.all.

export const PASSWORD = "the password of this account";

/** What src/lib/message-store.ts does, in memory. Records are copied in and out, as IndexedDB copies them. */
export function memoryStore() {
  const records = new Map<string, Kept>();
  const store: MessageStore = {
    read: async (tag) => structuredClone(records.get(tag)),
    change: async (tag, how) => {
      const next = how(structuredClone(records.get(tag)));
      if (next) records.set(tag, structuredClone(next));
      else records.delete(tag);
      return next;
    },
  };
  return { ...store, records };
}

/** A unit whose password is PASSWORD. */
export const createHousehold = async (buildingId: string, overrides: Parameters<typeof createUnit>[1] = {}) => createUnit(buildingId, { passwordHash: await passwordHashFor(PASSWORD), ...overrides });
/** A tenant rep whose password is PASSWORD. */
export const createRep = async (buildingId: string, overrides: Parameters<typeof createAdmin>[2] = {}) => createAdmin("tenant_rep", buildingId, { passwordHash: await passwordHashFor(PASSWORD), ...overrides });

export type Answer = { status: number; body: Record<string, unknown> };
/** A request as the page makes it. */
export type Asked = { action: string; with?: string; want?: string[]; id?: string; [field: string]: unknown };

/** A browser in which the account that is signed in now has the messages page open. Messages are not turned on in it yet. */
async function openPage({ now, store = memoryStore() }: { now?: () => number; store?: ReturnType<typeof memoryStore> } = {}) {
  const token = requestCookies.get(COOKIE_NAME)!.value;
  const tag = (await messageTag((await getSession())!)) ?? "no tag";
  /** Every body this browser sent. */
  const sent: string[] = [];
  /** What stands between this browser and the site, and hands on what it likes: `lies` changes what a look is answered, `meddle` anything. */
  const wire: { lies: ((answer: Look, asked: Asked) => unknown) | null; meddle: ((asked: Asked, reach: () => Promise<Response>) => Promise<Response>) | null } = { lies: null, meddle: null };
  const ask = async (body: string): Promise<Response> => {
    const asked = JSON.parse(body) as Asked;
    const answer = () => (wire.meddle ? wire.meddle(asked, () => reach(body)) : reach(body));
    if (!wire.lies || asked.action !== "look") return answer();
    const response = await answer();
    return response.ok ? Response.json(wire.lies((await response.json()) as Look, asked)) : response;
  };
  const reach = async (body: string) => {
    sent.push(body);
    requestCookies.set(COOKIE_NAME, token);
    try {
      return await POST(apiRequest(MESSAGES_API, { body: JSON.parse(body) }));
    } catch (error) {
      // notFound(), which Next.js answers with the page of an address that leads nowhere.
      if ((error as { digest?: string }).digest !== NOT_FOUND.digest) throw error;
      return new Response("<!DOCTYPE html>", { status: 404 });
    }
  };
  const client = messageClient({ tag, store, subtle: crypto.subtle, ask, now });
  const kept = () => store.records.get(tag);
  return {
    ...client,
    tag,
    token,
    store,
    sent,
    wire,
    /** What this browser keeps for the account. */
    kept,
    /** The account and the browser, as the server names them. Known after the first look. */
    account: () => kept()!.own!.account,
    id: () => kept()!.own!.browser,
    /** One request with this browser's session, tag and secret, and whatever `body` puts over them. */
    async raw(body: object): Promise<Answer> {
      const response = await ask(JSON.stringify({ tag, secret: kept()?.secret, ...body }));
      return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
    },
    /** This browser as the server's rule sees it. */
    async asker(): Promise<Asker> {
      requestCookies.set(COOKIE_NAME, token);
      return (await askerOf((await getSession())!, kept()!.secret))!;
    },
  };
}

export type TestBrowser = Awaited<ReturnType<typeof openPage>>;
type Options = Parameters<typeof openPage>[0];

export async function pageOfUnit(unit: { id: string; buildingId: string }, options?: Options): Promise<TestBrowser> {
  await signInAsUnit(unit);
  return openPage(options);
}

export async function pageOfAdmin(admin: { id: string; buildingId: string | null }, options?: Options): Promise<TestBrowser> {
  await signInAsAdmin(admin);
  return openPage(options);
}

/** Turns messages on in a browser, and looks once. */
export async function turnedOn(browser: TestBrowser): Promise<TestBrowser> {
  await browser.turnOn(PASSWORD);
  await browser.look();
  return browser;
}

/** A browser of `unit` with messages turned on. */
export const browserOfUnit = async (unit: { id: string; buildingId: string }, options?: Options) => turnedOn(await pageOfUnit(unit, options));
/** A browser of `admin` with messages turned on. */
export const browserOfAdmin = async (admin: { id: string; buildingId: string | null }, options?: Options) => turnedOn(await pageOfAdmin(admin, options));

/** The texts of a conversation, oldest first. */
export const texts = (view: View) => view.conversation!.messages.map(({ text }) => text);

/** What `browser` reads in its conversation with `other`. */
export const reads = async (browser: TestBrowser, other: TestBrowser | string) => texts(await browser.look(typeof other === "string" ? other : other.account()));

/** Why `work` was refused, or null if it was not. */
export async function refusalOf(work: Promise<unknown>): Promise<Reason | null> {
  try {
    await work;
    return null;
  } catch (error) {
    if (error instanceof Refused) return error.reason;
    throw error;
  }
}

/** Accepts whatever is new on either side of a conversation, as somebody who trusts everything would. */
export async function acceptAll(browser: TestBrowser, other: TestBrowser) {
  const view = await browser.look(other.account());
  await browser.acceptOwn(view.news.map(({ line }) => line));
  const { person, news } = view.conversation!;
  if (news) await browser.accept(person.account, news.browsers.map(({ line }) => line), { name: person.name, role: person.role });
}

/** A key and a secret as a browser would send them, for a request made by hand. */
export async function newKey() {
  const { publicKey } = await newKeyPair(crypto.subtle);
  return { key: toBase64url(publicKey), secret: toBase64url(crypto.getRandomValues(new Uint8Array(32))) };
}

/** An envelope of a request, as the route hands it to the rule. */
export const bytesOf = ({ browser, enc, sealed }: { browser: string; enc: string; sealed: string }) => ({ browser, enc: fromBase64url(enc, 65)!, sealed: fromBase64url(sealed, SEALED_BYTES)! });

/**
 * Two things at once, in the order that is hardest to meet by chance: a transaction does
 * `first`, `other` begins and gets as far as what that holds (a table, a row, a lock), the
 * transaction does `then` and ends, and `other` goes on. Fails if `other` does not wait for it.
 */
export async function inTheMiddleOf<T>(first: (tx: Prisma.TransactionClient) => Promise<unknown>, other: () => Promise<T>, then: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => {}): Promise<T> {
  let going: Promise<T> | undefined;
  await prisma.$transaction(async (tx) => {
    await first(tx);
    going = other();
    going.catch(() => {});
    const waits = () => tx.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
    while ((await waits()).length === 0);
    await then(tx);
  });
  return going!;
}

/** Every row of the five tables, counted. */
export async function countMessages() {
  const [accounts, browsers, messages, envelopes, blocks] = await Promise.all([prisma.messageAccount.count(), prisma.messageBrowser.count(), prisma.sealedMessage.count(), prisma.sealedEnvelope.count(), prisma.messageBlock.count()]);
  return { accounts, browsers, messages, envelopes, blocks };
}

export const expectNothingKept = async () => expect(await countMessages()).toEqual({ accounts: 0, browsers: 0, messages: 0, envelopes: 0, blocks: 0 });
