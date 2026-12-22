import { globSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// @/lib/email reads the key when it is first loaded: it is set before anything is. Nothing leaves the machine, the client is a mock.
const { send, sendBatch } = vi.hoisted(() => {
  process.env.RESEND_API_KEY = "a-key-of-the-tests";
  return { send: vi.fn(), sendBatch: vi.fn() };
});
vi.mock("resend", () => ({ Resend: class { emails = { send }; batch = { send: sendBatch }; } }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

import { POST as rotate } from "@/app/api/admin/units/[id]/rotate/route";
import { GET as weeklyDigest } from "@/app/api/cron/weekly-digest/route";
import { POST } from "@/app/api/messages/route";
import { PATCH as saveSettings } from "@/app/api/settings/route";
import type { Prisma } from "@/generated/prisma/client";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MESSAGE_LIMITS } from "@/lib/message-limits";
import { afterMessage, askerOf, clearOldMessages, deleteConversation, endMessages, look, removeBrowser, setBlocked, take, type Asker, type Look } from "@/lib/messages";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { afterResponseTasks, forgetAfterResponse, runAfterResponse } from "./helpers/after-response";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit } from "./helpers/factories";
import { PASSWORD, acceptAll, browserOfAdmin, browserOfUnit, bytesOf, countMessages, createHousehold, createRep, newKey, pageOfUnit, inTheMiddleOf, reads, refusalOf, turnedOn, type TestBrowser } from "./helpers/messages";
import { acceptEmail, linksIn, sentEmails } from "./helpers/outbox";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Messages on the server: who exists for whom, what is stored, and what each answer tells.
// The browsers here run the page's own code against the real route (tests/helpers/messages.ts).
// What a browser believes of the server is tests/b14-browser.test.ts; every kind of visitor is
// tests/b14-visitors.test.ts.

cheapPasswordHashing();
beforeEach(() => {
  forgetAfterResponse();
  acceptEmail(send, sendBatch);
});

const NOWHERE = "00000000-0000-4000-8000-000000000000";
const DAY = 24 * 60 * 60 * 1000;

/** Two households and the tenant rep of one building, with messages turned on in one browser each. */
async function neighbors() {
  const building = await createBuilding();
  const [unitA, unitB] = [await createHousehold(building.id, { label: "3A", floor: 3, letter: "A" }), await createHousehold(building.id, { label: "5B", floor: 5, letter: "B" })];
  const repAccount = await createRep(building.id, { name: "Rosa" });
  return { building, unitA, unitB, repAccount, a: await browserOfUnit(unitA), b: await browserOfUnit(unitB), rep: await browserOfAdmin(repAccount) };
}

type Sent = { action: "send"; id: string; to: string; envelopes: { browser: string; enc: string; sealed: string }[] };

/** The last message `from` handed in, as its page made it. */
function lastSent(from: TestBrowser): Sent {
  const { id, to, envelopes } = from.sent.map((body) => JSON.parse(body) as Sent).filter(({ action }) => action === "send").at(-1)!;
  return { action: "send", id, to, envelopes };
}

describe("two accounts of a building", () => {
  it("write to each other, and each reads both sides", async () => {
    const { a, b } = await neighbors();

    await a.send(b.account(), "Hello from 3A");
    await b.look(a.account());
    await b.send(a.account(), "And from 5B");

    expect(await reads(a, b)).toEqual(["Hello from 3A", "And from 5B"]);
    expect(await reads(b, a)).toEqual(["Hello from 3A", "And from 5B"]);
    expect((await a.look(b.account())).conversation!.messages.map(({ mine }) => mine)).toEqual([true, false]);
    expect(await countMessages()).toEqual({ accounts: 3, browsers: 3, messages: 2, envelopes: 4, blocks: 0 });
  });

  it("may be a unit and the tenant rep, by the rep's name and role", async () => {
    const { a, rep } = await neighbors();

    await a.send(rep.account(), "For the rep");
    expect(await reads(rep, a)).toEqual(["For the rep"]);
    await rep.send(a.account(), "From the rep");
    expect(await reads(a, rep)).toEqual(["For the rep", "From the rep"]);
  });

  it("are never two admins", async () => {
    const { building, rep } = await neighbors();
    const second = await browserOfAdmin(await createRep(building.id));

    expect((await second.look()).people.map(({ name }) => name)).toEqual(["3A", "5B"]);
    expect(await refusalOf(second.look(rep.account()))).toBe("account");
  });
});

describe("who exists for whom", () => {
  it("lists the accounts that have messages turned on, and says no more of each than this", async () => {
    const { building, a, b, rep } = await neighbors();
    await createHousehold(building.id, { label: "9Z" }); // registered, with messages never turned on
    await createUnit(building.id, { label: "9Y", isRegistered: false });
    await createAdmin("mgmt_rep", building.id);

    const { body } = await a.raw({ action: "look" });

    expect(Object.keys(body).sort()).toEqual(["account", "browser", "browsers", "email", "people", "today"]);
    expect(body.people).toEqual([
      { account: rep.account(), household: false, name: "Rosa", role: "tenant_rep", open: true, earlier: false, blocked: false, messages: [] },
      { account: b.account(), household: true, name: "5B", role: null, open: true, earlier: false, blocked: false, messages: [] },
    ]);
  });

  it("answers for a unit without messages, for one that is not there and for a made-up id alike", async () => {
    const { a, building } = await neighbors();
    const silent = await createHousehold(building.id, { label: "9Z" });
    const answers = await Promise.all([silent.id, building.id, NOWHERE].flatMap((id) => [a.raw({ action: "look", with: id }), a.raw({ action: "delete", account: id }), a.raw({ action: "block", account: id, on: true })]));

    expect(answers).toEqual(answers.map(() => ({ status: 404, body: { error: "Not found", reason: "account" } })));
  });

  it("goes on listing an account that turned messages off to whoever has messages with it, and to nobody else", async () => {
    const { a, b, rep } = await neighbors();
    await a.send(b.account(), "Before");
    await b.remove("all");

    expect((await a.look()).people.find(({ name }) => name === "5B")).toMatchObject({ open: false, earlier: false });
    expect(await reads(a, lastSent(a).to)).toEqual(["Before"]);
    expect(await refusalOf(a.send(lastSent(a).to, "After"))).toBe("closed");
    // Nor is a message taken that is locked for the writer alone, who is all that is left.
    const { envelopes, ...message } = lastSent(a);
    expect(await a.raw({ ...message, id: crypto.randomUUID(), envelopes: envelopes.filter(({ browser }) => browser === a.id()) })).toMatchObject({ status: 409, body: { reason: "closed" } });
    expect((await rep.look()).people.map(({ name }) => name)).toEqual(["3A"]);
  });
});

describe("a conversation", () => {
  it("holds what its two sides wrote to each other, and nothing that either wrote to or was sent by somebody else", async () => {
    const { a, b, rep } = await neighbors();
    for (const [from, to, text] of [[a, b, "a to b"], [b, a, "b to a"], [a, rep, "a to rep"], [rep, a, "rep to a"], [b, rep, "b to rep"], [rep, b, "rep to b"]] as const) {
      await acceptAll(from, to);
      await from.send(to.account(), text);
    }

    const given = async (one: TestBrowser, other: TestBrowser) => ((await one.raw({ action: "look", with: other.account() })).body as Look).conversation!.messages.length;
    for (const [one, other] of [[a, b], [b, a], [a, rep], [rep, a], [b, rep], [rep, b]] as const) expect(await given(one, other)).toBe(2);
    expect([...(await reads(a, b))].sort()).toEqual(["a to b", "b to a"]);
  });
});

describe("a conversation somebody is not a side of", () => {
  it("does not exist for them: not for a neighbor, and not for the tenant rep", async () => {
    const { a, b, rep, building } = await neighbors();
    const c = await browserOfUnit(await createHousehold(building.id, { label: "7C" }));
    await a.send(b.account(), "Between 3A and 5B");
    const { id } = lastSent(a);

    for (const other of [c, rep]) {
      for (const side of [a, b]) {
        const { body } = await other.raw({ action: "look", with: side.account(), want: [id] });
        expect(body.conversation).toMatchObject({ messages: [] });
        expect(JSON.stringify(body)).not.toContain(id);
      }
      expect((await other.look()).people.every(({ unread }) => unread === 0)).toBe(true);
    }
  });

  it("is not reached by asking for its message inside another conversation", async () => {
    const { a, b, rep } = await neighbors();
    await a.send(b.account(), "For 5B");
    const { id } = lastSent(a);

    const { body } = await a.raw({ action: "look", with: rep.account(), want: [id] });

    expect(body.conversation).toMatchObject({ messages: [] });
  });
});

describe("sending", () => {
  it("takes the writer and the building from the session, and stores what the table says and nothing more", async () => {
    const { a, b, building, unitB } = await neighbors();
    await a.send(b.account(), "Hello");
    const { envelopes } = lastSent(a);
    const id = crypto.randomUUID();
    const before = await everyRow();

    const answer = await a.raw({ action: "send", id, to: b.account(), envelopes, from: b.account(), unitId: unitB.id, buildingId: NOWHERE, day: "2020-01-01", browser: b.id() });

    expect(answer).toEqual({ status: 200, body: { ok: true } });
    const added = rowsChanged(before, await everyRow());
    expect(added.map(({ table, change }) => `${change} ${table}`).sort()).toEqual(["added sealed_envelopes", "added sealed_envelopes", "added sealed_messages"]);
    const row = added.find(({ table }) => table === "sealed_messages")!.row;
    expect(Object.keys(row).sort()).toEqual(["browser_id", "browser_key", "building_id", "day", "from_id", "id", "to_id"]);
    expect(row).toMatchObject({ id, building_id: building.id, from_id: a.account(), to_id: b.account(), browser_id: a.id() });
    // A day and no time.
    expect((row.day as Date).toISOString()).toMatch(/T00:00:00\.000Z$/);
    expect(Object.keys(added.find(({ table }) => table === "sealed_envelopes")!.row).sort()).toEqual(["browser_id", "enc", "id", "message_id", "sealed"]);
  });

  it("is refused unless it is locked for exactly the browsers both sides have now", async () => {
    const { a, b, rep, unitA } = await neighbors();
    await a.send(b.account(), "Hello");
    const { envelopes } = lastSent(a);
    const before = await everyRow();
    const attempt = (list: unknown[]) => a.raw({ action: "send", id: crypto.randomUUID(), to: b.account(), envelopes: list });
    const refused = { status: 409, body: { error: "The message was not sent", reason: "browsers" } };

    expect(await attempt(envelopes.slice(0, 1))).toEqual(refused);
    expect(await attempt(envelopes.slice(1))).toEqual(refused);
    expect(await attempt([...envelopes, { ...envelopes[0], browser: rep.id() }])).toEqual(refused);
    expect(await attempt([envelopes[0], { ...envelopes[1], browser: NOWHERE }])).toEqual(refused);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    // A browser that was added since.
    await browserOfUnit(unitA);
    expect(await attempt(envelopes)).toEqual(refused);
  });

  it("stores the same message once, however often it is handed in", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const message = lastSent(a);

    const again = await Promise.all([a.raw(message), a.raw(message), a.raw(message)]);

    expect(again.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(await countMessages()).toMatchObject({ messages: 1, envelopes: 2 });
    // Though nothing new could be sent by now: it was, and the writer is to be told so.
    await b.remove("all");
    expect((await a.raw({ ...message, id: crypto.randomUUID() })).status).toBe(409);
    expect((await a.raw(message)).status).toBe(200);
  });

  it("stores it once when the first time and the second arrive together", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const message = { ...lastSent(a), id: crypto.randomUUID() };

    const both = await Promise.all([a.raw(message), a.raw(message), a.raw(message), a.raw(message)]);

    expect(both.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(await countMessages()).toMatchObject({ messages: 2, envelopes: 4 });
  });

  it("does not take an id that is another account's message, and leaves that message as it is", async () => {
    const { a, b, rep } = await neighbors();
    await a.send(b.account(), "The first");
    await b.send(rep.account(), "Something else");
    const before = await everyRow();

    const answer = await b.raw({ ...lastSent(b), id: lastSent(a).id });

    expect(answer).toMatchObject({ status: 409, body: { reason: "browsers" } });
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is refused to an account that holds as many messages to another as it may", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const { id } = lastSent(a);
    // As many as it may have but one, each with a copy on either side.
    await prisma.$executeRaw`INSERT INTO sealed_messages SELECT gen_random_uuid()::text, building_id, from_id, to_id, day, browser_id, browser_key FROM sealed_messages, generate_series(3, ${MESSAGE_LIMITS.waiting})`;
    await prisma.$executeRaw`INSERT INTO sealed_envelopes (id, message_id, browser_id, enc, sealed) SELECT gen_random_uuid()::text, m.id, browser, e.enc, e.sealed FROM sealed_messages m, unnest(ARRAY[${a.id()}, ${b.id()}]) AS browser, (SELECT enc, sealed FROM sealed_envelopes LIMIT 1) e WHERE m.id <> ${id}`;

    const next = () => a.raw({ ...lastSent(a), id: crypto.randomUUID() });
    expect((await next()).status).toBe(200);
    expect(await next()).toMatchObject({ status: 409, body: { reason: "full" } });
    // The other direction has a count of its own. Deleting the own copies makes room, though the other side keeps its own.
    expect((await b.raw({ ...lastSent(a), id: crypto.randomUUID(), to: a.account() })).status).toBe(200);
    await a.deleteConversation(b.account());
    expect((await next()).status).toBe(200);
    expect(await prisma.sealedEnvelope.count({ where: { browserId: b.id() } })).toBe(MESSAGE_LIMITS.waiting + 2);
  });
});

describe("a household's second browser", () => {
  it("reads what is written after it was added, on either side, and nothing from before", async () => {
    const { a, b, unitA } = await neighbors();
    await a.send(b.account(), "Before");
    const phone = await browserOfUnit(unitA);
    // It is not told that there is one it has no copy of.
    const { people, conversation } = (await phone.raw({ action: "look", with: b.account() })).body as Look;
    expect([conversation!.messages, people.find(({ account }) => account === b.account())!.messages]).toEqual([[], []]);
    await acceptAll(a, b);
    await acceptAll(b, a);
    await acceptAll(phone, b);
    await b.send(a.account(), "From the neighbor, before all");
    await b.look(a.account());
    const later = await browserOfUnit(unitA);
    expect(((await later.raw({ action: "look" })).body as Look).people.find(({ account }) => account === b.account())!.messages).toEqual([]);
    await later.remove(later.id());

    await a.send(b.account(), "From the first");
    await b.send(a.account(), "From the neighbor");
    await phone.send(b.account(), "From the second");

    const after = ["From the neighbor, before all", "From the first", "From the neighbor", "From the second"];
    expect(await reads(phone, b)).toEqual(after);
    expect(await reads(a, b)).toEqual(["Before", ...after]);
    expect(await reads(b, a)).toEqual(["Before", ...after]);
  });
});

describe("blocking", () => {
  /** Everything a browser can ask about an account, as the server answers it. */
  const asked = async (browser: TestBrowser, other: string) => {
    const { envelopes } = lastSent(browser);
    const answers = [];
    for (const body of [{ action: "look" }, { action: "look", with: other }, { action: "send", id: crypto.randomUUID(), to: other, envelopes }, { action: "look", with: other }]) answers.push(await browser.raw(body));
    // The ids of messages are the writer's own, and new each time.
    return JSON.parse(JSON.stringify(answers).replace(/"messages":\[[^\]]*\]/g, (list) => `"messages":${(list.match(/"id"/g) ?? []).length}`)) as unknown;
  };

  it("keeps nothing of what the blocked account writes for the one that blocked it, and answers it as always", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "First");
    await a.deleteConversation(b.account());
    const usual = await asked(a, b.account());
    await a.deleteConversation(b.account());
    const envelopes = async () => (await prisma.sealedEnvelope.findMany({ where: { browserId: b.id(), message: { fromId: a.account() } } })).map(({ enc, sealed }) => (enc === null && sealed === null ? "empty" : "full")).sort();
    const before = await envelopes();

    await b.block(a.account(), true);

    expect(await asked(a, b.account())).toEqual(usual);
    await a.send(b.account(), "While blocked");
    expect(await reads(a, b)).toContain("While blocked");
    expect(await reads(b, a)).not.toContain("While blocked");
    expect((await b.look()).people.find(({ account }) => account === a.account())).toMatchObject({ blocked: true, unread: 0 });
    // Two were written since, and what is stored of them for 5B holds nothing. Not even one that is asked for by its id is given out.
    expect(await envelopes()).toEqual(["empty", "empty", ...before]);
    const { body } = await b.raw({ action: "look", with: a.account(), want: [lastSent(a).id] });
    expect(JSON.stringify(body)).not.toContain(lastSent(a).id);
  });

  // Not the page's own requests alone: whoever wants to know can make any. The same ones are
  // made twice, by somebody who is blocked and by somebody who is not, and answered alike.
  type Neighbors = Awaited<ReturnType<typeof neighbors>>;
  it.each<[string, (ask: (body: object) => Promise<void>, first: Sent, s: Neighbors) => Promise<void>]>([
    ["hands a message in again after deleting it", async (ask, first) => {
      await ask({ action: "delete", account: first.to });
      await ask(first);
    }],
    ["does so from an account that has another browser by then", async (ask, first, { unitA }) => {
      await ask({ action: "delete", account: first.to });
      await browserOfUnit(unitA);
      await ask(first);
    }],
    ["does so when the other side has added a browser", async (ask, first, { unitB }) => {
      await ask({ action: "delete", account: first.to });
      await browserOfUnit(unitB);
      await ask(first);
    }],
    ["does so when the other side has turned messages off, and on again", async (ask, first, { b, unitB }) => {
      await ask({ action: "delete", account: first.to });
      await b.remove("all");
      await ask(first);
      await browserOfUnit(unitB);
      await ask(first);
    }],
    ["does so when the other side has deleted the conversation as well", async (ask, first, { a, b }) => {
      await ask({ action: "delete", account: first.to });
      await b.deleteConversation(a.account());
      await ask(first);
    }],
    ["uses its id for a message to somebody else after deleting it", async (ask, first, { b, rep }) => {
      const envelopes = first.envelopes.map((one) => (one.browser === b.id() ? { ...one, browser: rep.id() } : one));
      await ask({ action: "delete", account: first.to });
      await ask({ ...first, to: rep.account(), envelopes });
    }],
  ])("answers a blocked account that %s like one that is not blocked", async (_, asks) => {
    const answers = async (blocked: boolean) => {
      const s = await neighbors();
      const { a, b, rep } = s;
      await b.block(a.account(), blocked);
      await a.send(b.account(), "Do you get this?");
      const first = lastSent(a);
      const names = new Map([[a.account(), "3A"], [a.id(), "3A's browser"], [b.account(), "5B"], [b.id(), "5B's browser"], [rep.account(), "the rep"], [rep.id(), "the rep's browser"], [first.id, "the message"]]);
      const answered: unknown[] = [];
      await asks(async (body) => {
        for (const one of [body, { action: "look", with: first.to }, { action: "look" }]) answered.push(await a.raw(one));
      }, first, s);
      // Ids by name, keys and locked texts by their length, and lists in no order: they are sorted by id.
      const alike = (value: unknown): unknown => {
        if (typeof value === "string") return names.get(value) ?? (value.length >= 36 ? `${value.length} letters` : value);
        if (Array.isArray(value)) return value.map(alike).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
        return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, alike(one)])) : value;
      };
      return answered.map(alike);
    };
    expect(await answers(true)).toEqual(await answers(false));
  });

  it("does not show in the id an account has after it turned messages off and on again, its own or the other's", async () => {
    const ids = async (blocked: boolean) => {
      const { a, b, unitA, unitB } = await neighbors();
      const before = [a.account(), b.account()];
      await b.block(a.account(), blocked);
      for (const one of [a, b]) await one.remove("all");
      const after = [(await browserOfUnit(unitA)).account(), (await browserOfUnit(unitB)).account()];
      return after.map((id, i) => (id === before[i] ? "the same" : "a new one"));
    };
    expect(await ids(true)).toEqual(await ids(false));
  });

  it("stops the one that blocked from writing as well, until it unblocks", async () => {
    const { a, b } = await neighbors();
    await b.block(a.account(), true);

    expect(await refusalOf(b.send(a.account(), "Hello"))).toBe("blocking");
    await b.block(a.account(), true); // twice is once
    await b.block(a.account(), false);
    await b.send(a.account(), "Hello");
    expect(await reads(a, b)).toEqual(["Hello"]);
  });

  it("is lifted by the one that blocked, for itself alone", async () => {
    const { building, a, b } = await neighbors();
    const c = await browserOfUnit(await createHousehold(building.id, { label: "7C" }));
    for (const one of [b, c]) await one.block(a.account(), true);
    await b.block(a.account(), false);

    const blocked = async (one: TestBrowser) => (await one.look()).people.find(({ account }) => account === a.account())!.blocked;
    expect([await blocked(b), await blocked(c)]).toEqual([false, true]);
  });

  it("does not bring back what was written in the meantime", async () => {
    const { a, b } = await neighbors();
    await b.block(a.account(), true);
    await a.send(b.account(), "While blocked");
    await b.block(a.account(), false);
    await a.send(b.account(), "Afterwards");

    expect(await reads(b, a)).toEqual(["Afterwards"]);
  });

  it("outlives turning messages off and on again, on either side", async () => {
    const { a, b, unitA } = await neighbors();
    await b.block(a.account(), true);
    await a.remove("all");
    const back = await browserOfUnit(unitA);
    await back.send(b.account(), "Me again");

    expect(back.account()).toBe((await prisma.messageBlock.findFirstOrThrow()).blockedId);
    expect(await reads(b, back)).toEqual([]);
  });

  it("is not for a tenant rep: a tenant would believe that what is dropped was read", async () => {
    const { a, rep } = await neighbors();
    const before = await everyRow();

    expect((await rep.raw({ action: "block", account: a.account(), on: true })).status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("deleting a conversation", () => {
  it("deletes every copy the account has, in all its browsers, and none of the other side's", async () => {
    const { a, b, rep, unitA } = await neighbors();
    const phone = await browserOfUnit(unitA);
    await acceptAll(a, b);
    await a.send(b.account(), "One");
    await acceptAll(b, a);
    await b.send(a.account(), "Two");
    await a.send(rep.account(), "Another conversation");

    await a.deleteConversation(b.account());

    expect(await reads(a, b)).toEqual([]);
    expect(await reads(phone, b)).toEqual([]);
    expect(await prisma.sealedEnvelope.count({ where: { browserId: { in: [a.id(), phone.id()] }, message: { OR: [{ toId: b.account() }, { fromId: b.account() }] } } })).toBe(0);
    expect(await reads(b, a)).toEqual(["One", "Two"]);
    expect(await reads(a, rep)).toEqual(["Another conversation"]);
  });

  it("leaves no row once both sides have done it", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "One");
    await a.deleteConversation(b.account());
    await b.deleteConversation(a.account());

    expect(await countMessages()).toMatchObject({ messages: 0, envelopes: 0 });
  });
});

describe("the browsers of an account", () => {
  it("are added with the account's password and not without it", async () => {
    const { unitA } = await neighbors();
    const page = await pageOfUnit(unitA);
    const before = await everyRow();

    expect(await refusalOf(page.turnOn("a wrong password"))).toBe("password");
    expect(page.kept()).toBeUndefined();
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("share the limit on guesses with the settings: ten in a quarter of an hour", async () => {
    const { unitA } = await neighbors();
    const change = (currentPassword: string) => saveSettings(apiRequest("/api/settings", { method: "PATCH", body: { currentPassword, newPassword: "another password" } }));
    const page = await pageOfUnit(unitA);
    // One was used to turn messages on in the first browser.
    for (let guess = 0; guess < 5; guess++) expect(await refusalOf(page.turnOn("a wrong password"))).toBe("password");
    for (let guess = 0; guess < 4; guess++) expect((await change("wrong")).status).toBe(401);

    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("later");
    expect((await change(PASSWORD)).status).toBe(429);
  });

  it("are five at most; the sixth takes the place of them all or is refused", async () => {
    const { b, unitA } = await neighbors();
    for (let count = 1; count < MESSAGE_LIMITS.browsers; count++) await browserOfUnit(unitA);
    const page = await pageOfUnit(unitA);
    const before = await everyRow();

    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("crowded");
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    await page.turnOn(PASSWORD, true);
    expect((await page.look()).browsers).toMatchObject([{ here: true }]);
    expect((await b.look()).people.filter(({ name }) => name === "3A")).toHaveLength(1);
  });

  it("are removed one by one, each with every copy it had; it is told so when it looks", async () => {
    const { a, b, unitA } = await neighbors();
    const phone = await browserOfUnit(unitA);
    await acceptAll(a, b);
    await a.send(b.account(), "Hello");

    await a.remove(phone.id());

    expect(await refusalOf(phone.look())).toBe("browser");
    expect(phone.kept()).toBeUndefined();
    expect(await countMessages()).toMatchObject({ messages: 1, envelopes: 2 });
    expect(await reads(a, b)).toEqual(["Hello"]);
  });

  it("are only the account's own to remove", async () => {
    const { a, b } = await neighbors();
    const before = await everyRow();

    expect(await a.raw({ action: "remove", browser: b.id() })).toEqual({ status: 404, body: { error: "Not found", reason: "account" } });
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("all removed is messages turned off: whose account it is stays, and nothing else", async () => {
    const { a, b, unitA } = await neighbors();
    const account = a.account();
    await a.email(true);
    await b.look(account);
    await b.send(account, "Hello");
    await runAfterResponse();
    await a.remove("all");
    await b.deleteConversation(account);

    expect(await countMessages()).toMatchObject({ accounts: 3, browsers: 2, messages: 0, envelopes: 0 });
    expect(await prisma.messageAccount.findUnique({ where: { id: account } })).toEqual({ id: account, buildingId: unitA.buildingId, unitId: unitA.id, ownerSince: unitA.qrTokenCreatedAt, membershipId: null, wantsEmail: false, emailedOn: null });
    // The neighbors know it by that when it turns messages on again.
    expect((await browserOfUnit(unitA)).account()).toBe(account);
  });

  it("are added with a new secret each time", async () => {
    const { a, b } = await neighbors();
    const before = await everyRow();

    // Its own, and another account's.
    for (const { secret } of [a.kept()!, b.kept()!]) {
      expect(await a.raw({ action: "add", password: PASSWORD, key: (await newKey()).key, secret, replace: true })).toMatchObject({ status: 409, body: { reason: "changed" } });
    }
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("a session without a browser's secret reads nothing, however it was come by", async () => {
    const { a, b, unitA } = await neighbors();
    await a.send(b.account(), "Hello");
    // The door code gives a session of the household, and no password.
    const page = await pageOfUnit(unitA);
    const before = await everyRow();

    for (const secret of [undefined, "", "x", (await newKey()).secret, b.kept()!.secret]) {
      for (const action of ["look", "send", "delete", "block", "remove", "email"]) {
        const { status, body } = await page.raw({ action, secret, with: b.account(), account: b.account(), browser: "all", on: true });
        expect([400, 403]).toContain(status);
        expect(["input", "browser"]).toContain(body.reason);
      }
    }
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("the email", () => {
  const sent = () => sentEmails(send, sendBatch);

  it("is off until it is asked for", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    await runAfterResponse();

    expect((await b.look()).email).toBe(false);
    expect(sent()).toEqual([]);
  });

  it("says that there is a message and not from whom, once a day at most, and never of an own one", async () => {
    const { a, b, unitB } = await neighbors();
    await prisma.unit.update({ where: { id: unitB.id }, data: { email: "unit5b@example.test", firstName: "Ben" } });
    await b.email(true);
    const write = async (from: TestBrowser, to: TestBrowser, text: string) => {
      await from.look(to.account());
      await from.send(to.account(), text);
      await runAfterResponse();
    };

    await write(a, b, "The very text");
    await write(a, b, "And another");
    await write(b, a, "Mine");

    expect(sent()).toHaveLength(1);
    const [email] = sent();
    expect(email.to).toBe("unit5b@example.test");
    expect(linksIn(email.html).filter((link) => link.endsWith("/messages"))).toHaveLength(1);
    for (const secret of ["The very text", "3A", "5B", "Ben", a.account(), b.account(), lastSent(a).id]) expect(`${email.subject} ${email.html}`).not.toContain(secret);

    // The next day.
    await prisma.messageAccount.updateMany({ where: { wantsEmail: true }, data: { emailedOn: new Date(Date.now() - 2 * DAY) } });
    await write(a, b, "Tomorrow");
    expect(sent()).toHaveLength(2);

    await b.email(false);
    await prisma.messageAccount.updateMany({ data: { emailedOn: null } });
    await write(a, b, "Later");
    expect(sent()).toHaveLength(2);
  });

  it("goes to an admin's own address, and to nobody once the role is gone", async () => {
    const { a, rep, repAccount } = await neighbors();
    await rep.email(true);
    await a.send(rep.account(), "Hello");
    await runAfterResponse();
    expect(sent().map(({ to }) => to)).toEqual([repAccount.email]);

    // Changed behind the back of the routes, which would have ended the account with it.
    await prisma.messageAccount.updateMany({ data: { emailedOn: null } });
    await prisma.adminMembership.updateMany({ where: { adminId: repAccount.id }, data: { builtIn: "mgmt_rep" } });
    await afterMessage(lastSent(a).id);
    expect(sent()).toHaveLength(1);
  });

  it("is not sent for what a blocked account writes, and waits until the writer has been answered", async () => {
    const { a, b, unitB } = await neighbors();
    await prisma.unit.update({ where: { id: unitB.id }, data: { email: "unit5b@example.test" } });
    await b.email(true);
    await b.block(a.account(), true);

    await a.send(b.account(), "Hello");
    expect(afterResponseTasks()).toBe(1);
    await runAfterResponse();

    expect(sent()).toEqual([]);
    expect(await prisma.messageAccount.count({ where: { emailedOn: { not: null } } })).toBe(0);
  });

  it("that cannot be sent takes nothing from the writer, and is not a line in the log that names anybody", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const { a, b, unitB } = await neighbors();
    await prisma.unit.update({ where: { id: unitB.id }, data: { email: "unit5b@example.test" } });
    await b.email(true);
    vi.spyOn(prisma.messageAccount, "updateMany").mockRejectedValueOnce(new Error("Invalid value for unit5b@example.test"));

    await a.send(b.account(), "Hello");
    await runAfterResponse();

    expect(said.mock.calls).toEqual([["[messages] A request failed:", "Error"]]);
  });
});

describe("messages that are too old", () => {
  const age = (days: number) => prisma.$executeRaw`UPDATE sealed_messages SET day = day - ${days}::int`;

  it("are not shown on the day they are, and are deleted by the next message anybody sends", async () => {
    const { a, b, rep } = await neighbors();
    await a.send(b.account(), "Hello");
    await age(MESSAGE_LIMITS.days);
    expect(await reads(b, a)).toEqual(["Hello"]);

    await age(1);
    expect(await reads(b, a)).toEqual([]);
    expect((await b.look()).people.find(({ account }) => account === a.account())!.unread).toBe(0);
    expect(await countMessages()).toMatchObject({ messages: 1, envelopes: 2 });

    await a.send(rep.account(), "Something new");
    await runAfterResponse();
    expect(await countMessages()).toMatchObject({ messages: 1, envelopes: 2 });
    expect(await reads(rep, a)).toEqual(["Something new"]);
  });

  it("are deleted once a week whether or not anybody writes, and a failure there keeps no digest back", async () => {
    vi.stubEnv("CRON_SECRET", "a-secret-of-the-test");
    const run = () => weeklyDigest(apiRequest("/api/cron/weekly-digest", { headers: { authorization: "Bearer a-secret-of-the-test" } }));
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    await age(MESSAGE_LIMITS.days + 1);

    expect((await run()).status).toBe(200);
    expect(await countMessages()).toMatchObject({ messages: 0, envelopes: 0 });

    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("the database is gone"));
    expect((await run()).status).toBe(200);
    expect(said.mock.calls).toEqual([["[messages] Could not clear old messages"]]);
  });
});

describe("an account that ends while a request is running", () => {
  it("has written nothing, and has blocked nobody", async () => {
    const { a, b, unitA, repAccount } = await neighbors();
    await a.send(b.account(), "Hello");
    const me = await a.asker();
    const { envelopes, to } = lastSent(a);
    await signInAsAdmin(repAccount);
    expect((await rotate(apiRequest(`/api/admin/units/${unitA.id}/rotate`, { method: "POST" }), { params: Promise.resolve({ id: unitA.id }) })).status).toBe(200);

    expect(await take(me, { id: crypto.randomUUID(), to, envelopes: envelopes.map(bytesOf) })).toBeNull();
    expect(await setBlocked(me, to, true)).toBe(false);
    expect(await deleteConversation(me, to)).toBe(false);
    expect(await look(me, to, [])).toBeNull();
    expect(await countMessages()).toMatchObject({ messages: 1, envelopes: 1, blocks: 0 });
  });

  it("many at once end in an order that leaves nothing half done", async () => {
    const { a, b, unitB } = await neighbors();
    await a.send(b.account(), "Hello");
    const [me, message] = [await a.asker(), lastSent(a)];
    const envelopes = message.envelopes.map(bytesOf);
    const other = await b.asker();

    // Messages being stored while the only browser they are for is removed, the unit's account
    // ends and old messages are cleared away.
    const outcomes = await Promise.all([
      ...Array.from({ length: 12 }, () => take(me, { id: crypto.randomUUID(), to: message.to, envelopes })),
      removeBrowser(other, "all"),
      clearOldMessages(),
      prisma.$transaction((tx) => endMessages(tx, { unitId: unitB.id })),
      afterMessage(message.id),
      clearOldMessages(),
    ]);

    const stored = outcomes.slice(0, 12).filter((outcome) => outcome === "stored").length;
    expect(outcomes.slice(0, 12).every((outcome) => ["stored", "browsers", "closed", null].includes(outcome as string | null))).toBe(true);
    // Each that was stored is there with the writer's copy, and none has a copy for a browser that is gone.
    expect(await countMessages()).toMatchObject({ browsers: 2, messages: stored + 1, envelopes: stored + 1, blocks: 0 });
  });
});

describe("what a request holds is looked at, every field of it", () => {
  const badInput = { status: 400, body: { error: "Invalid request", reason: "input" } };
  const ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  const NO_ID = [undefined, null, 7, "", "x", ID.toUpperCase(), ID.replaceAll("-", ""), `${ID}\n`, `{${ID}}`, [ID], { id: ID }];
  const NO_SWITCH = [undefined, null, 1, "true", "on", {}];
  /** What is not `length` bytes in the one way they are written here. */
  const noBytes = (sound: string) => [undefined, null, 7, "", sound.slice(1), `${sound}A`, `${sound}=`, `+${sound.slice(1)}`, ` ${sound.slice(1)}`, [sound]];
  /** The right number of bytes, and no point of the curve: another kind of point, one beside the curve, nothing. */
  const NO_POINT = [`B${"A".repeat(86)}`, `BA${"_".repeat(85)}`, "A".repeat(87)];

  it("the body, the action and the secret of the browser", async () => {
    const { a, unitA } = await neighbors();
    await signInAsUnit(unitA);
    const before = await everyRow();
    for (const body of [null, [], "look", 7, true]) {
      const response = await POST(apiRequest("/api/messages", { body }));
      expect([response.status, await response.json()], JSON.stringify(body)).toEqual([400, badInput.body]);
    }
    const garbled = new Request("http://localhost:3000/api/messages", { method: "POST", body: '{"action":' });
    expect((await POST(garbled as Parameters<typeof POST>[0])).status).toBe(400);

    for (const action of [undefined, null, 7, "", "LOOK", "toString", "__proto__", "constructor", ["look"]]) expect(await a.raw({ action, account: NOWHERE, on: true }), String(action)).toEqual(badInput);
    const { secret } = a.kept()!;
    for (const bad of noBytes(secret)) expect(await a.raw({ action: "look", secret: bad ?? null }), String(bad)).toEqual(badInput);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("whom a look, a deletion, a block or a removal names, and what it asks for", async () => {
    const { a, b } = await neighbors();
    const before = await everyRow();
    const [, ...namesNobody] = NO_ID;
    const attempts: object[] = [
      ...namesNobody.map((other) => ({ action: "look", with: other })),
      ...[null, "x", {}, { length: 1 }, [null], [7], ["x"], [ID, ID.toUpperCase()], Array(MESSAGE_LIMITS.perAnswer + 1).fill(NOWHERE)].map((want) => ({ action: "look", with: b.account(), want })),
      ...NO_ID.map((account) => ({ action: "delete", account })),
      ...NO_ID.map((account) => ({ action: "block", account, on: true })),
      ...NO_SWITCH.map((on) => ({ action: "block", account: b.account(), on })),
      ...[...NO_ID, "ALL", ["all"]].map((browser) => ({ action: "remove", browser })),
      ...NO_SWITCH.map((on) => ({ action: "email", on })),
    ];
    for (const attempt of attempts) expect(await a.raw(attempt), JSON.stringify(attempt).slice(0, 120)).toEqual(badInput);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("a message: its id, whom it is for, and how many envelopes of which bytes for which browsers", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const sound = { ...lastSent(a), id: crypto.randomUUID() };
    const [own, theirs] = sound.envelopes;
    const before = await everyRow();
    const withFirst = (change: object) => ({ envelopes: [{ ...own, ...change }, theirs] });
    const attempts: object[] = [
      ...NO_ID.map((id) => ({ id })),
      ...NO_ID.map((to) => ({ to })),
      ...[undefined, null, {}, [], "x", { length: 2, 0: own, 1: theirs }, [null, null], [7], [[]], [{}]].map((envelopes) => ({ envelopes })),
      { envelopes: Array.from({ length: 2 * MESSAGE_LIMITS.browsers + 1 }, () => ({ ...own, browser: crypto.randomUUID() })) },
      { envelopes: [own, own] },
      { envelopes: [own, theirs, { ...theirs, enc: own.enc }] },
      ...NO_ID.map((browser) => withFirst({ browser })),
      ...[...noBytes(own.enc), ...NO_POINT].map((enc) => withFirst({ enc })),
      ...noBytes(own.sealed).map((sealed) => withFirst({ sealed })),
    ];
    for (const attempt of attempts) expect(await a.raw({ ...sound, ...attempt }), JSON.stringify(attempt).slice(0, 160)).toEqual(badInput);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(await a.raw(sound)).toEqual({ status: 200, body: { ok: true } });
  });

  it("a browser that is added: its key, its secret, the password and what becomes of the others", async () => {
    const building = await createBuilding();
    const { key, secret } = await newKey();
    const sound = { action: "add", key, secret, password: PASSWORD, replace: false };
    const attempts: object[] = [
      ...[...noBytes(key), ...NO_POINT].map((bad) => ({ key: bad })),
      ...noBytes(secret).map((bad) => ({ secret: bad })),
      ...[undefined, null, 7, "", [PASSWORD], "x".repeat(1025)].map((password) => ({ password })),
      ...[null, 1, "true", "", {}].map((replace) => ({ replace })),
    ];
    // Ten in an hour for each account.
    for (let start = 0; start < attempts.length; start += 10) {
      const page = await pageOfUnit(await createHousehold(building.id, { label: `${start}` }));
      for (const attempt of attempts.slice(start, start + 10)) expect(await page.raw({ ...sound, ...attempt }), JSON.stringify(attempt).slice(0, 160)).toEqual(badInput);
    }
    expect(await countMessages()).toEqual({ accounts: 0, browsers: 0, messages: 0, envelopes: 0, blocks: 0 });
    expect((await (await pageOfUnit(await createHousehold(building.id, { label: "99" }))).raw(sound)).status).toBe(200);
  });
});

describe("a request that fails", () => {
  it("is answered and logged with the kind of failure, and nothing of what was asked or what the database said", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.$executeRaw`ALTER TABLE message_blocks RENAME TO message_blocks_away`;
    try {
      expect(await a.raw({ ...lastSent(a), id: crypto.randomUUID() })).toEqual({ status: 500, body: { error: "Something went wrong", reason: "failed" } });
    } finally {
      await prisma.$executeRaw`ALTER TABLE message_blocks_away RENAME TO message_blocks`;
    }
    expect(log.mock.calls).toEqual([["[messages] A request failed:", "P2021"]]);
  });
});

describe("how often an account may ask", () => {
  it.each([["look", 600], ["send", 120], ["delete", 60], ["add", 10]])("%s: %i times, whatever comes of it, from however many browsers", async (action, limit) => {
    const building = await createBuilding();
    const unit = await createHousehold(building.id);
    const [one, two] = [await pageOfUnit(unit), await pageOfUnit(unit)];
    // Refused before anything is looked up, and counted all the same.
    const ask = (page: TestBrowser) => page.raw({ action, tag: "of another account" });
    for (let count = 0; count < limit; count++) {
      const { status } = await ask(count % 2 === 0 ? one : two);
      if (status !== 409) expect.fail(`refused with ${status} after ${count}`);
    }

    expect(await ask(one)).toEqual({ status: 429, body: { error: "Too many requests. Please try again later.", reason: "later" } });
    expect((await ask(two)).status).toBe(429);
    // Each kind has a count of its own, and so has each account.
    expect((await one.raw({ action: action === "look" ? "email" : "look", tag: "x" })).status).toBe(409);
    expect((await ask(await pageOfUnit(await createHousehold(building.id)))).status).toBe(409);
  });

  it("is said with when to ask again", async () => {
    const page = await pageOfUnit(await createHousehold((await createBuilding()).id));
    for (let count = 0; count < 10; count++) await page.raw({ action: "add" });
    let answer: Response | undefined;
    page.wire.meddle = async (_, reach) => (answer = await reach()).clone();
    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("later");
    expect(Number(answer!.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("the database, by itself", () => {
  const day = new Date("2026-12-20T00:00:00Z");
  const point = (first = 4) => Uint8Array.from({ length: 65 }, (_, at) => (at === 0 ? first : 1));

  it("refuses an account of two owners, bytes of another size, and a message or a block that is not between two accounts of one building", async () => {
    const { building, unitA, repAccount, a, b } = await neighbors();
    const [unitC, elsewhere] = [await createHousehold(building.id, { label: "7C" }), await browserOfUnit(await createHousehold((await createBuilding()).id))];
    await a.send(b.account(), "Hello");
    const [{ id: messageId }, membership] = [await prisma.sealedMessage.findFirstOrThrow(), await prisma.adminMembership.findFirstOrThrow({ where: { adminId: repAccount.id } })];
    await prisma.messageAccount.deleteMany({ where: { membershipId: membership.id } });
    const extra = await prisma.messageBrowser.create({ data: { accountId: a.account(), publicKey: point(), secretHash: "0".repeat(64), addedOn: day } });
    const before = await everyRow();

    const [account, browser] = [{ buildingId: building.id }, { accountId: a.account(), publicKey: point(), secretHash: "1".repeat(64), addedOn: day }];
    const message = { id: crypto.randomUUID(), buildingId: building.id, fromId: a.account(), toId: b.account(), day, browserId: a.id(), browserKey: point() };
    const envelope = { messageId, browserId: extra.id, enc: point(), sealed: new Uint8Array(3088) };
    const refused: [string, () => Promise<unknown>][] = [
      ["message_accounts_owner", () => prisma.messageAccount.create({ data: { ...account, unitId: unitC.id } })],
      ["message_accounts_owner", () => prisma.messageAccount.create({ data: { ...account, ownerSince: day } })],
      ["message_accounts_owner", () => prisma.messageAccount.create({ data: { ...account, unitId: unitC.id, ownerSince: day, membershipId: membership.id } })],
      ["", () => prisma.messageAccount.create({ data: { ...account, unitId: unitA.id, ownerSince: unitA.qrTokenCreatedAt } })],
      ["message_browsers_public_key", () => prisma.messageBrowser.create({ data: { ...browser, publicKey: new Uint8Array(64) } })],
      ["message_browsers_public_key", () => prisma.messageBrowser.create({ data: { ...browser, publicKey: point(2) } })],
      ["message_browsers_secret_hash", () => prisma.messageBrowser.create({ data: { ...browser, secretHash: a.kept()!.secret } })],
      ["", () => prisma.messageBrowser.create({ data: { ...browser, secretHash: extra.secretHash } })],
      ["sealed_messages_browser_key", () => prisma.sealedMessage.create({ data: { ...message, browserKey: new Uint8Array(32) } })],
      ["sealed_messages_two_accounts", () => prisma.sealedMessage.create({ data: { ...message, toId: a.account() } })],
      ["", () => prisma.sealedMessage.create({ data: { ...message, toId: elsewhere.account() } })],
      ["", () => prisma.sealedMessage.create({ data: { ...message, fromId: elsewhere.account() } })],
      ["sealed_envelopes_sizes", () => prisma.sealedEnvelope.create({ data: { ...envelope, enc: new Uint8Array(64) } })],
      ["sealed_envelopes_sizes", () => prisma.sealedEnvelope.create({ data: { ...envelope, sealed: new Uint8Array(3072) } })],
      ["sealed_envelopes_sizes", () => prisma.sealedEnvelope.create({ data: { ...envelope, enc: null } })],
      ["sealed_envelopes_sizes", () => prisma.sealedEnvelope.create({ data: { ...envelope, sealed: null } })],
      ["", () => prisma.sealedEnvelope.create({ data: { ...envelope, browserId: a.id() } })],
      ["message_blocks_two_accounts", () => prisma.messageBlock.create({ data: { blockerId: a.account(), blockedId: a.account() } })],
    ];
    for (const [constraint, attempt] of refused) await expect(attempt(), `${constraint} ${attempt}`).rejects.toThrow(constraint);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    // The same rows as they should be: it was not something else about them.
    await prisma.messageBrowser.create({ data: browser });
    await prisma.sealedMessage.create({ data: message });
    await prisma.sealedEnvelope.create({ data: envelope });
  });
});

describe("the code", () => {
  const files = [...globSync("{src,scripts}/**/*.{ts,tsx,mts,mjs,js}"), "prisma/seed.ts"].filter((path) => !path.startsWith("src/generated/")).map((path) => ({ path, text: readFileSync(path, "utf8") }));

  it("reaches the five tables in one file", () => {
    // As Prisma names them, on their own or loaded alongside another row, and as the database does.
    const named = /message_?(account|browser|block)|sealed_?(message|envelope)/i;

    expect(files.length).toBeGreaterThan(200);
    expect(files.filter(({ text }) => named.test(text)).map(({ path }) => path)).toEqual(["src/lib/messages.ts"]);
  });

  it("asks that file for what is listed here, and nowhere for a list, a count or a print of messages", () => {
    // A file that is added to this list should be one that messages are for, or that ends an account.
    const asks = files.flatMap(({ path, text }) => [...text.matchAll(/import (type )?\{([^}]*)\} from "(?:@\/lib|\.)\/messages"/g)].map(([, type, names]) => `${path}: ${type ?? ""}${names.split(",").map((name) => name.trim()).filter((name) => name && !name.startsWith("type ")).join(", ")}`));

    expect(asks.sort()).toEqual([
      "src/app/api/admin/units/[id]/rotate/route.ts: endMessages",
      "src/app/api/auth/logout/route.ts: removeBrowsersWith, secretsIn",
      "src/app/api/cron/weekly-digest/route.ts: clearOldMessages",
      "src/app/api/messages/route.ts: addBrowser, afterMessage, askerOf, deleteConversation, isSecret, look, mayMessage, messageTag, removeBrowser, setBlocked, setEmail, take",
      "src/app/api/settings/route.ts: messageTags, removeOtherBrowsers, secretsIn",
      "src/app/dashboard/page.tsx: mayMessage",
      "src/app/messages/page.tsx: mayMessage, messageTag",
      "src/lib/message-client.ts: type GivenMessage, Look, Person",
      "src/lib/password-reset.ts: removeOtherBrowsers",
      "src/lib/role-assignment.ts: endMessages",
      "src/lib/role-definitions.ts: endMessages",
      "src/proxy.ts: mayMessage",
    ]);
    // By no other way.
    expect(files.filter(({ text }) => /(import\(|require\(|export .* from )["'(].*\/messages["']/.test(text)).map(({ path }) => path)).toEqual([]);
  });

  it("keeps the columns that the threat model names, and no other", async () => {
    const columns = await prisma.$queryRaw<{ table: string; column: string }[]>`
      SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('message_accounts', 'message_browsers', 'sealed_messages', 'sealed_envelopes', 'message_blocks')`;
    const kept = Object.groupBy(columns, ({ table }) => table);
    const rows = [...readFileSync("docs/messages-threat-model.md", "utf8").matchAll(/^\| `(\w+)` \| ([^|]*) \|/gm)];

    expect(Object.keys(kept)).toHaveLength(5);
    for (const [table, list] of Object.entries(kept)) {
      const [, , named] = rows.find(([, name]) => name === table) ?? [];
      expect([...(named ?? "").matchAll(/`(\w+)`/g)].map(([, column]) => column).sort(), table).toEqual(list!.map(({ column }) => column).sort());
    }
  });
});

describe("a browser that is removed while something it asked for is under way", () => {
  // Prisma reads a row and the rows it points at one after the other. What was there for the
  // first may be gone for the second, and is then null where the type says that it cannot be.
  const table = (name: string) => (tx: Prisma.TransactionClient) => tx.$executeRawUnsafe(`LOCK TABLE "${name}" IN ACCESS EXCLUSIVE MODE`);
  // What together() and alone() in src/lib/messages.ts take turns by.
  const theirTurn = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tenantnet messages'))`;
  const remove = ({ browser }: Asker) => (tx: Prisma.TransactionClient) => tx.messageBrowser.delete({ where: { id: browser } });

  it("asks for nothing any more", async () => {
    const own = await browserOfUnit(await createHousehold((await createBuilding()).id));
    const me = await own.asker();
    const session = (await getSession())!;
    const asking = () => askerOf(session, own.kept()!.secret);

    expect(await asking()).toEqual(me);
    const gone = (tx: Prisma.TransactionClient) => remove(me)(tx).then(() => tx.messageAccount.delete({ where: { id: me.account } }));
    expect(await inTheMiddleOf(table("message_accounts"), asking, gone)).toBeNull();
  });

  it("is told of no message, and nothing breaks", async () => {
    const { a, b } = await neighbors();
    await b.email(true);
    await a.send(b.account(), "Hello");

    await inTheMiddleOf(table("message_browsers"), () => afterMessage(lastSent(a).id), remove(await b.asker()));
    expect(sentEmails(send, sendBatch)).toEqual([]);
  });

  it("has blocked nobody, and written nothing", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    await b.look(a.account());
    const { envelopes, to } = lastSent(a);
    const write = (me: Asker) => () => take(me, { id: crypto.randomUUID(), to, envelopes: envelopes.map(bytesOf) });
    const [me, other] = [await a.asker(), await b.asker()];

    expect(await inTheMiddleOf(theirTurn, () => setBlocked(other, me.account, true), remove(other))).toBe(false);
    await turnedOn(b);
    expect(await inTheMiddleOf(theirTurn, write(me), remove(await b.asker()))).toBe("closed");
    await turnedOn(b);
    expect(await inTheMiddleOf(theirTurn, write(me), remove(me))).toBe("browsers");
    expect(await countMessages()).toMatchObject({ messages: 1, blocks: 0 });
  });
});

describe("a role that holds messages", () => {
  it("is what an admin of the tenant side needs, and it may be a role a system admin defined", async () => {
    const { building, a } = await neighbors();
    const passwordHash = await passwordHashFor(PASSWORD);
    const organizer = await createAdminWithRole(await createRole({ name: "Organizer", permissions: ["messages"] }), building.id, { name: "Omar", passwordHash });
    const helper = await browserOfAdmin(organizer);

    await a.send(helper.account(), "Hello Omar");
    expect(await reads(helper, a)).toEqual(["Hello Omar"]);
    expect((await a.look()).people.filter(({ household }) => !household).map(({ name, role }) => [name, role]).sort()).toEqual([["Omar", "Organizer"], ["Rosa", "tenant_rep"]]);
  });
});
