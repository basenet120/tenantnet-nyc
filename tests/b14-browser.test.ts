import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { newKeyPair, type KeyPair } from "@/lib/hpke";
import { padded, seal, toBase64url, type Browser, type Course } from "@/lib/message-crypto";
import { MESSAGE_LIMITS } from "@/lib/message-limits";
import type { GivenMessage, Look } from "@/lib/messages";
import { cheapPasswordHashing } from "./helpers/accounts";
import { everyRow, rowsChanged } from "./helpers/database";
import { createBuilding, createUnit } from "./helpers/factories";
import { PASSWORD, acceptAll, browserOfAdmin, browserOfUnit, countMessages, createHousehold, createRep, memoryStore, pageOfUnit, reads, refusalOf, texts, type TestBrowser } from "./helpers/messages";

// What a browser believes, and what it does not, however the site answers. It runs the page's
// own code (src/lib/message-client.ts) against the real route; where the site lies, `wire`
// changes the answer on its way. The parts of a message each alone, changed byte by byte, are
// tests/b14-crypto.test.ts.

cheapPasswordHashing();

const subtle = crypto.subtle;
const DAY = 24 * 60 * 60 * 1000;

/** Two households and the tenant rep of one building, with messages turned on in one browser each. */
async function neighbors(options: Parameters<typeof browserOfUnit>[1] = {}) {
  const building = await createBuilding();
  const [unitA, unitB] = [await createHousehold(building.id, { label: "3A", floor: 3, letter: "A" }), await createHousehold(building.id, { label: "5B", floor: 5, letter: "B" })];
  const repAccount = await createRep(building.id, { name: "Rosa" });
  return { building, unitA, unitB, repAccount, a: await browserOfUnit(unitA, options), b: await browserOfUnit(unitB), rep: await browserOfAdmin(repAccount) };
}

/** The unit once its door code was replaced and somebody registered it anew, as far as messages can tell. */
const nextHousehold = (unit: { id: string }) => prisma.unit.update({ where: { id: unit.id }, data: { qrTokenCreatedAt: new Date(Date.now() + 1000) } });

const lineOf = (browser: TestBrowser) => `${browser.id()} ${toBase64url(browser.kept()!.keys.publicKey)}`;
const sends = (browser: TestBrowser) => browser.sent.filter((body) => (JSON.parse(body) as { action: string }).action === "send").map((body) => JSON.parse(body) as { id: string; envelopes: { browser: string }[] });

/** A browser that is nobody's: the site made it up, and has its private key. */
async function madeUp(): Promise<Browser & { keys: KeyPair }> {
  const keys = await newKeyPair(subtle);
  return { id: crypto.randomUUID(), key: toBase64url(keys.publicKey), keys };
}

/** A message the site made up, locked for `reader` with `keys`, which it says is `key`'s. */
async function forged(course: Course, writer: Browser & { keys: KeyPair }, reader: TestBrowser, text: string, claimed: Browser = writer): Promise<GivenMessage> {
  const { enc, sealed } = await seal(subtle, course, writer, { id: reader.id(), key: toBase64url(reader.kept()!.keys.publicKey) }, padded(text, Date.now()));
  return { id: course.id, mine: false, browser: claimed.id, key: claimed.key, enc: toBase64url(enc), sealed: toBase64url(sealed) };
}

/** The site's answer with the conversation changed. */
const withConversation = (answer: Look, change: (conversation: NonNullable<Look["conversation"]>) => object): Look => (answer.conversation ? { ...answer, conversation: { ...answer.conversation, ...change(answer.conversation) } } : answer);
/** The site's answer with one more message, handed over in full when it is asked for. */
const withMessage = (message: GivenMessage) => (answer: Look) => withConversation(answer, ({ messages }) => ({ messages: [...messages, message] }));

describe("the browsers of the own account", () => {
  it("are this one alone to begin with: another is news, and nothing is written until its owner says whose it is", async () => {
    const { a, b, unitA } = await neighbors();
    const phone = await browserOfUnit(unitA);

    const { news, browsers } = await a.look();
    expect(news).toEqual([{ line: lineOf(phone), id: phone.id(), name: expect.stringMatching(/^\d{5}$/), day: browsers[0].day }]);
    expect(browsers.map(({ id, here }) => [id, here]).sort()).toEqual([[a.id(), true], [phone.id(), false]].sort());
    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");
    // The new browser asks the same about the old one.
    expect((await phone.look()).news.map(({ line }) => line)).toEqual([lineOf(a)]);
    expect(sends(a)).toEqual([]);

    await a.acceptOwn([lineOf(phone)]);
    await a.send(b.account(), "Hello");
    expect((await a.look()).news).toEqual([]);
  });

  it("that the site adds are never written to unasked", async () => {
    const { a, b } = await neighbors();
    await a.look(b.account());
    const spy = await madeUp();
    a.wire.lies = (answer) => ({ ...answer, browsers: [...answer.browsers, { id: spy.id, key: spy.key, day: answer.today }] });

    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");
    expect((await a.look()).news.map(({ line }) => line)).toEqual([`${spy.id} ${spy.key}`]);
    expect(sends(a)).toEqual([]);
  });

  it("are not added by accepting somebody else's: the own account is nobody to write to", async () => {
    const { a, b } = await neighbors();
    await a.look(b.account());
    const spy = await madeUp();
    const me = a.account();
    // The site calls 3A's own account "Unit 5B", and says that this one has a new browser. Whoever
    // accepted that would from then on lock every message, to anybody, for the site as well.
    a.wire.meddle = async (asked) => {
      const answer = (await (await past(a, { action: "look", want: asked.want })).json()) as Look;
      const people = answer.people.map((person) => (person.account === b.account() ? { ...person, account: me } : person));
      return Response.json({ ...answer, people, conversation: { browsers: [{ id: spy.id, key: spy.key }], messages: [] } });
    };

    expect(await refusalOf(a.look(me))).toBe("failed");
    expect(await refusalOf(a.look())).toBe("failed");
    expect(await refusalOf(a.send(me, "Hello"))).toBe("failed");
    expect(a.kept()!.known.get(me)!.keys).toEqual([lineOf(a)]);
  });

  it("are news again when one that was gone comes back", async () => {
    const { a, unitA } = await neighbors();
    const phone = await browserOfUnit(unitA);
    await a.acceptOwn([lineOf(phone)]);
    expect((await a.look()).news).toEqual([]);
    a.wire.lies = (answer) => ({ ...answer, browsers: answer.browsers.filter(({ id }) => id === a.id()) });
    await a.look();
    a.wire.lies = null;

    expect((await a.look()).news.map(({ line }) => line)).toEqual([lineOf(phone)]);
  });
});

/** The same request with this browser's session, past whatever is on its wire. */
async function past(browser: TestBrowser, body: object): Promise<Response> {
  const { meddle, lies } = browser.wire;
  browser.wire.meddle = browser.wire.lies = null;
  const answer = await browser.raw(body);
  Object.assign(browser.wire, { meddle, lies });
  return Response.json(answer.body, { status: answer.status });
}

describe("the browsers of the other side", () => {
  it("are taken as they come the first time, and that is said", async () => {
    const { a, b } = await neighbors();
    const { conversation } = await a.look(b.account());

    expect(conversation).toMatchObject({ news: null, compared: "no", person: { name: "5B" } });
    expect(a.kept()!.known.get(b.account())).toEqual({ name: "5B", role: null, keys: [lineOf(b)], former: [], compared: [] });
  });

  it("are taken the first time with those that wrote and are gone by then", async () => {
    const { a, b, unitB } = await neighbors();
    const phone = await browserOfUnit(unitB);
    await acceptAll(phone, a);
    await phone.send(a.account(), "From a telephone that was lost since");
    await b.remove(phone.id());

    const { conversation } = await a.look(b.account());
    expect(conversation).toMatchObject({ news: null, held: 0, messages: [{ text: "From a telephone that was lost since" }] });
    await a.send(b.account(), "Hello");
    expect(await reads(a, b)).toEqual(["From a telephone that was lost since", "Hello"]);
  });

  it("are news when one is added: it is not written to, and what it wrote is held back, until it is accepted", async () => {
    const { a, b, unitB } = await neighbors();
    await a.send(b.account(), "Hello");
    const phone = await browserOfUnit(unitB);
    await acceptAll(phone, a);
    await phone.send(a.account(), "From the new one");
    const before = sends(a).length;

    const { conversation } = await a.look(b.account());
    expect(conversation!.news).toEqual({ browsers: [{ line: lineOf(phone), id: phone.id(), name: expect.stringMatching(/^\d{5}$/), day: null }], before: null, another: false });
    expect(texts(await a.look(b.account()))).toEqual(["Hello"]);
    expect(conversation).toMatchObject({ held: 1, unreadable: 0 });
    // It is still to be read.
    expect((await a.look()).people.find(({ account }) => account === b.account())!.unread).toBe(1);
    expect(await refusalOf(a.send(b.account(), "Hello again"))).toBe("news");
    expect(sends(a)).toHaveLength(before);

    await a.accept(b.account(), [lineOf(phone)], { name: "5B", role: null });
    expect(texts(await a.look(b.account()))).toEqual(["Hello", "From the new one"]);
    await a.send(b.account(), "Hello again");
    expect(sends(a).at(-1)!.envelopes.map(({ browser }) => browser).sort()).toEqual([a.id(), b.id(), phone.id()].sort());
  });

  it("are news when the site puts another key in the place of one", async () => {
    const { a, b } = await neighbors();
    await a.look(b.account());
    const spy = await madeUp();
    a.wire.lies = (answer) => withConversation(answer, () => ({ browsers: [{ id: b.id(), key: spy.key }] }));

    expect((await a.look(b.account())).conversation!.news!.browsers.map(({ line }) => line)).toEqual([`${b.id()} ${spy.key}`]);
    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");
    expect(sends(a)).toEqual([]);
  });

  it("are news when one that was gone comes back; what it wrote before stays readable", async () => {
    const { a, b } = await neighbors();
    await b.look(a.account());
    await b.send(a.account(), "Before");
    await a.look(b.account());
    a.wire.lies = (answer) => withConversation(answer, () => ({ browsers: [] }));
    expect(texts(await a.look(b.account()))).toEqual(["Before"]);
    a.wire.lies = null;

    const { conversation } = await a.look(b.account());
    expect(conversation!.news!.browsers.map(({ line }) => line)).toEqual([lineOf(b)]);
    expect(conversation!.messages.map(({ text }) => text)).toEqual(["Before"]);
    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");
  });

  it("that one conversation accepted are not accepted in another", async () => {
    const { a, b, rep } = await neighbors();
    await a.look(b.account());
    await a.look(rep.account());
    await a.accept(b.account(), [lineOf(b)], { name: "5B", role: null });
    a.wire.lies = (answer) => withConversation(answer, ({ browsers }) => ({ browsers: [...browsers, { id: b.id(), key: toBase64url(b.kept()!.keys.publicKey) }] }));

    expect((await a.look(rep.account())).conversation!.news!.browsers.map(({ line }) => line)).toEqual([lineOf(b)]);
    expect(await refusalOf(a.send(rep.account(), "For the rep alone"))).toBe("news");
  });
});

describe("what an account is called", () => {
  it("is news when it changes, and nothing is written until it is accepted", async () => {
    const { a, b } = await neighbors();
    await a.look(b.account());
    a.wire.lies = (answer) => ({ ...answer, people: answer.people.map((person) => (person.account === b.account() ? { ...person, name: "7C" } : person)) });

    expect((await a.look(b.account())).conversation!.news).toEqual({ browsers: [], before: { name: "5B", role: null }, another: false });
    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");

    await a.accept(b.account(), [], { name: "7C", role: null });
    expect((await a.look(b.account())).conversation!.news).toBeNull();
  });

  it("is news when the site exchanges two of them", async () => {
    const { a, b, building } = await neighbors();
    const c = await browserOfUnit(await createHousehold(building.id, { label: "7C" }));
    await a.look(b.account());
    await a.look(c.account());
    const names = new Map([[b.account(), "7C"], [c.account(), "5B"]]);
    a.wire.lies = (answer) => ({ ...answer, people: answer.people.map((person) => ({ ...person, name: names.get(person.account) ?? person.name })) });

    for (const [other, called] of [[b, "5B"], [c, "7C"]] as const) {
      expect((await a.look(other.account())).conversation!.news!.before).toEqual({ name: called, role: null });
      expect(await refusalOf(a.send(other.account(), "Hello"))).toBe("news");
    }
  });

  it("is news when a role does", async () => {
    const { a, rep } = await neighbors();
    await a.look(rep.account());
    a.wire.lies = (answer) => ({ ...answer, people: answer.people.map((person) => (person.account === rep.account() ? { ...person, role: "Secretary" } : person)) });

    expect((await a.look(rep.account())).conversation!.news!.before).toEqual({ name: "Rosa", role: "tenant_rep" });
    expect(await refusalOf(a.send(rep.account(), "Hello"))).toBe("news");
  });

  // What was accepted is kept by account, and which account is 5B is for the site to say: a new
  // one would be a way around everything that was accepted. A new household is one as well, and
  // so is whoever replaces a door code and registers the unit.
  it("is news when another account has the name of one that is known: nothing of it is believed", async () => {
    const { a, b, unitB } = await neighbors();
    await b.look(a.account());
    await b.send(a.account(), "From the household you know");
    await a.look(b.account());
    const next = await browserOfUnit(await nextHousehold(unitB));
    await next.look(a.account());
    await next.send(a.account(), "From whoever lives there now");

    const { conversation } = await a.look(next.account());
    expect(conversation).toMatchObject({ news: { browsers: [{ line: lineOf(next) }], before: null, another: true }, messages: [], held: 1, compared: "no", person: { name: "5B", unread: 1 } });
    expect(await refusalOf(a.send(next.account(), "Hello"))).toBe("news");
    expect(sends(a)).toEqual([]);
    // Looking again changes nothing, and neither does the account that is known.
    expect((await a.look(next.account())).conversation!.news!.another).toBe(true);
    expect((await a.look(b.account())).conversation).toMatchObject({ news: null, messages: [{ text: "From the household you know" }] });

    await a.accept(next.account(), [lineOf(next)], { name: "5B", role: null });
    expect((await a.look(next.account())).conversation).toMatchObject({ news: null, messages: [{ text: "From whoever lives there now" }], held: 0 });
    await a.send(next.account(), "Hello");
    expect(await reads(next, a)).toEqual(["From whoever lives there now", "Hello"]);
  });

  it("is news under a known name whichever of the two came first, and comparing numbers answers it as well", async () => {
    const { a, b, rep, building } = await neighbors();
    const c = await browserOfUnit(await createHousehold(building.id, { label: "7C" }));
    await a.look(c.account());
    a.wire.lies = (answer) => ({ ...answer, people: answer.people.map((person) => (person.account === b.account() ? { ...person, name: "7C" } : person)) });

    const { conversation } = await a.look(b.account());
    expect(conversation!.news).toMatchObject({ before: null, another: true });
    await a.confirm(conversation!);
    expect((await a.look(b.account())).conversation).toMatchObject({ news: null, compared: "yes" });

    // In whatever role: that is for the site to say as well.
    a.wire.lies = (answer) => ({ ...answer, people: answer.people.map((person) => (person.account === rep.account() ? { ...person, name: "7C" } : person)) });
    expect((await a.look(rep.account())).conversation).toMatchObject({ news: { another: true }, person: { name: "7C", role: "tenant_rep" } });
  });

  it("is no news under a name that nobody known here has, nor for two admins without a name in different roles", async () => {
    const { a, b, rep, building } = await neighbors();
    await a.look(b.account());
    expect((await a.look(rep.account())).conversation!.news).toBeNull();

    const role = await prisma.role.create({ data: { name: "Secretary", side: "tenant", permissions: ["messages"] } });
    const [chair, secretary] = [await createRep(building.id), await createRep(building.id)];
    await prisma.admin.updateMany({ where: { id: { in: [chair.id, secretary.id] } }, data: { name: null } });
    await prisma.adminMembership.updateMany({ where: { adminId: secretary.id }, data: { builtIn: null, roleId: role.id } });
    const [first, second] = [await browserOfAdmin(chair), await browserOfAdmin(secretary)];
    for (const one of [first, second]) expect((await a.look(one.account())).conversation).toMatchObject({ news: null, person: { name: "" } });

    // Two of the same role look the same.
    const third = await createRep(building.id);
    await prisma.admin.update({ where: { id: third.id }, data: { name: null } });
    expect((await a.look((await browserOfAdmin(third)).account())).conversation!.news).toMatchObject({ another: true });
  });

  it("is what it was last accepted as, once the site names nobody", async () => {
    const { a, rep, repAccount } = await neighbors();
    await a.send(rep.account(), "Hello");
    const { account } = (await a.look()).people.find(({ household }) => !household)!;
    await prisma.adminMembership.updateMany({ where: { adminId: repAccount.id }, data: { builtIn: "mgmt_rep" } });

    const { body } = await a.raw({ action: "look" });
    expect((body.people as { account: string }[]).find((person) => person.account === account)).toMatchObject({ name: null, role: null, open: false });
    expect((await a.look(account)).conversation).toMatchObject({ person: { name: "Rosa", role: "tenant_rep", open: false }, news: null });
  });
});

describe("a message", () => {
  /** What `a` is shown of its conversation with `b`, when the site does `lies` to its answers. */
  async function shown(a: TestBrowser, b: TestBrowser, lies: (answer: Look) => Look) {
    a.wire.lies = lies;
    const { conversation } = await a.look(b.account());
    return { texts: conversation!.messages.map(({ text }) => text), held: conversation!.held, unreadable: conversation!.unreadable };
  }
  /** The messages of the conversation with `b` as the site has them, envelopes included. It can put them wherever it likes. */
  async function had(a: TestBrowser, b: TestBrowser): Promise<GivenMessage[]> {
    const ids = [...sends(a), ...sends(b)].map(({ id }) => id);
    return ((await (await past(a, { action: "look", with: b.account(), want: ids })).json()) as Look).conversation!.messages;
  }

  it("is not shown when the site says that something about it is otherwise", async () => {
    const { a, b } = await neighbors();
    const spy = await madeUp();
    const another = crypto.randomUUID();
    await b.look(a.account());
    await b.send(a.account(), "Hello");
    const [message] = await had(a, b);
    const flipped = (text: string) => (text[9] === "A" ? `${text.slice(0, 9)}B${text.slice(10)}` : `${text.slice(0, 9)}A${text.slice(10)}`);

    const lies: [string, Partial<GivenMessage>][] = [
      ["who wrote it", { mine: true }],
      ["its id", { id: another }],
      ["the browser it was written in", { browser: another }],
      ["that browser's key", { key: spy.key }],
      ["what is locked", { sealed: flipped(message.sealed!) }],
      ["the key it is locked with", { enc: toBase64url(spy.keys.publicKey) }],
      ["how it is written", { sealed: `${message.sealed}=` }],
    ];
    for (const [what, lie] of lies) {
      a.clear();
      expect(await shown(a, b, (answer) => withConversation(answer, () => ({ messages: [{ ...message, ...lie }] }))), what).toEqual({ texts: [], held: 0, unreadable: 1 });
    }
    a.clear();
    expect(await shown(a, b, (answer) => withConversation(answer, () => ({ messages: [message] })))).toEqual({ texts: ["Hello"], held: 0, unreadable: 0 });
  });

  it("cannot be moved into another conversation, by either side it has", async () => {
    const { a, b, rep } = await neighbors();
    await b.look(a.account());
    await b.send(a.account(), "From 5B");
    await a.send(b.account(), "To 5B");
    const taken = await had(a, b);
    expect(taken.filter(({ sealed }) => sealed)).toHaveLength(2);
    expect(await reads(a, b)).toEqual(["From 5B", "To 5B"]);

    // The conversation with 5B has been read in this very page, and stays what it was.
    a.wire.lies = (answer) => withConversation(answer, () => ({ messages: taken }));
    const { conversation } = await a.look(rep.account());
    expect(conversation).toMatchObject({ messages: [], held: 0, unreadable: 2 });
    a.wire.lies = null;
    expect(await reads(a, b)).toEqual(["From 5B", "To 5B"]);
  });

  it("the site made up in a neighbor's name is not shown: it has no key of theirs", async () => {
    const { a, b } = await neighbors();
    await a.look(b.account());
    const spy = await madeUp();
    const course = { id: crypto.randomUUID(), from: b.account(), to: a.account() };
    const theirs = { id: b.id(), key: toBase64url(b.kept()!.keys.publicKey) };

    // Said to be of 5B's browser, it does not open. Said to be of one 5B has added, it is held back.
    expect(await shown(a, b, withMessage(await forged(course, spy, a, "Meet me at noon", theirs)))).toEqual({ texts: [], held: 0, unreadable: 1 });
    a.clear();
    expect(await shown(a, b, withMessage(await forged(course, spy, a, "Meet me at noon")))).toEqual({ texts: [], held: 1, unreadable: 0 });
    expect((await a.look(b.account())).conversation!.news!.browsers.map(({ line }) => line)).toEqual([`${spy.id} ${spy.key}`]);
  });

  it("the site made up in the reader's own name is not shown either", async () => {
    const { a, b } = await neighbors();
    await a.look(b.account());
    const spy = await madeUp();
    const course = { id: crypto.randomUUID(), from: a.account(), to: b.account() };

    expect(await shown(a, b, withMessage({ ...(await forged(course, spy, a, "I agree to leave")), mine: true }))).toEqual({ texts: [], held: 1, unreadable: 0 });
    expect((await a.look(b.account())).news.map(({ line, day }) => [line, day])).toEqual([[`${spy.id} ${spy.key}`, null]]);
  });

  it("is shown once, however often the site lists it", async () => {
    const { a, b } = await neighbors();
    await b.look(a.account());
    await b.send(a.account(), "Pay me back");

    expect(await shown(a, b, (answer) => withConversation(answer, ({ messages }) => ({ messages: [...messages, ...messages, ...messages] })))).toEqual({ texts: ["Pay me back"], held: 0, unreadable: 0 });
  });

  it("stands where the time it carries puts it, whatever the order of the site", async () => {
    let now = Date.now() - 60_000;
    const { a, b } = await neighbors({ now: () => now });
    for (const text of ["One", "Two", "Three"]) {
      now += 10_000;
      await a.send(b.account(), text);
    }
    for (const order of [1, -1]) {
      expect(await shown(a, b, (answer) => withConversation(answer, ({ messages }) => ({ messages: [...messages].sort((x, y) => order * (x.id < y.id ? -1 : 1)) })))).toMatchObject({ texts: ["One", "Two", "Three"] });
    }
  });

  it("that is older than any the site may still have is not shown: it was deleted, and is being shown again", async () => {
    let now = Date.now();
    const { a, b } = await neighbors({ now: () => now });
    await b.look(a.account());
    await b.send(a.account(), "Long ago");
    expect(await reads(a, b)).toEqual(["Long ago"]);
    a.clear();
    now += (MESSAGE_LIMITS.days + 3) * DAY;

    expect((await a.look(b.account())).conversation).toMatchObject({ messages: [], unreadable: 1 });
  });

  it("is new until it was shown or could not be opened, and then not any more, in this browser", async () => {
    const { a, b, unitB } = await neighbors();
    await acceptAll(b, a);
    const phone = await browserOfUnit(unitB);
    await acceptAll(b, a);
    await acceptAll(a, b);
    await acceptAll(phone, a);
    const unread = async (browser: TestBrowser) => (await browser.look()).people.find(({ account }) => account === a.account())!.unread;

    await a.send(b.account(), "One");
    await a.send(b.account(), "Two");
    expect([await unread(b), await unread(phone)]).toEqual([2, 2]);
    await b.look(a.account());
    expect([await unread(b), await unread(phone)]).toEqual([0, 2]);
    await b.send(a.account(), "An own one is never new");
    expect(await unread(phone)).toBe(2);
    // What this browser knows of a message goes with it.
    expect(b.kept()!.seen.size).toBe(2);
    await b.deleteConversation(a.account());
    await b.look(a.account());
    expect(b.kept()!.seen.size).toBe(0);
  });
});

describe("the safety number", () => {
  const number = async (browser: TestBrowser, other: TestBrowser) => (await browser.look(other.account())).conversation!.number;
  const compared = async (browser: TestBrowser, other: TestBrowser) => (await browser.look(other.account())).conversation!.compared;

  it("is the same on both sides, twelve groups of five, and another one with anybody else", async () => {
    const { a, b, rep } = await neighbors();

    expect(await number(a, b)).toEqual(await number(b, a));
    expect(await number(a, b)).toEqual(Array.from({ length: 12 }, () => expect.stringMatching(/^\d{5}$/)));
    expect(await number(a, rep)).not.toEqual(await number(a, b));
  });

  it("differs on the two screens when the site stands between them", async () => {
    const { a, b } = await neighbors();
    const spy = await madeUp();
    // From the very first look: nothing else would tell.
    a.wire.lies = (answer) => withConversation(answer, () => ({ browsers: [{ id: b.id(), key: spy.key }] }));

    expect((await a.look(b.account())).conversation!.news).toBeNull();
    expect(await number(a, b)).not.toEqual(await number(b, a));
  });

  it("differs when the site gives one side a browser of the other's, or of its own, that the other is not told of", async () => {
    const { a, b } = await neighbors();
    const spy = await madeUp();
    const sound = await number(b, a);
    // One of its own is in the number once its owner has said that it is theirs.
    a.wire.lies = (answer) => ({ ...answer, browsers: [...answer.browsers, { id: spy.id, key: spy.key, day: answer.today }] });
    const [news] = (await a.look(b.account())).news;
    await a.acceptOwn([news.line]);
    expect(await number(a, b)).toHaveLength(12);
    expect(await number(a, b)).not.toEqual(sound);
    a.wire.lies = (answer) => withConversation(answer, ({ browsers }) => ({ browsers: [...browsers, { id: spy.id, key: spy.key }] }));
    expect(await number(a, b)).not.toEqual(sound);
    a.wire.lies = null;
    expect(await number(a, b)).toEqual(sound);
  });

  it("stays compared until a browser is added on either side", async () => {
    const { a, b, unitA, unitB } = await neighbors();
    expect(await compared(a, b)).toBe("no");
    await a.confirm((await a.look(b.account())).conversation!);
    expect(await compared(a, b)).toBe("yes");
    // Each side says so for itself.
    expect(await compared(b, a)).toBe("no");

    const second = await browserOfUnit(unitB);
    expect(await compared(a, b)).toBe("changed");
    await a.confirm((await a.look(b.account())).conversation!);
    expect(await compared(a, b)).toBe("yes");

    await browserOfUnit(unitA);
    expect(await compared(a, b)).toBe("changed");
    await a.confirm((await a.look(b.account())).conversation!);

    // One less is no reason to compare again; one that comes back is.
    a.wire.lies = (answer) => withConversation(answer, ({ browsers }) => ({ browsers: browsers.filter(({ id }) => id !== second.id()) }));
    expect(await compared(a, b)).toBe("yes");
    a.wire.lies = null;
    expect(await compared(a, b)).toBe("changed");
  });

  it("is not shown while a browser of one's own is still to be answered for: it would be in it", async () => {
    const { a, b, unitA, unitB } = await neighbors();
    const phone = await browserOfUnit(unitA);

    expect(await a.look(b.account())).toMatchObject({ news: [{ line: lineOf(phone) }], conversation: { number: [], compared: "no" } });
    // The other side sees one: it cannot know. There is nothing on the first screen to compare it with.
    expect(await number(b, a)).toHaveLength(12);

    await a.acceptOwn([lineOf(phone)]);
    expect(await number(a, b)).toEqual(await number(b, a));

    // What the other side has to be answered for does not matter: that is what it is compared for.
    await browserOfUnit(unitB);
    expect((await a.look(b.account())).conversation).toMatchObject({ news: { another: false }, number: expect.objectContaining({ length: 12 }) });
  });

  it("is the same in every browser of a household, so that two of one's own can be checked with it too", async () => {
    const { a, b, unitA } = await neighbors();
    const phone = await browserOfUnit(unitA);
    await a.acceptOwn([lineOf(phone)]);
    await acceptAll(phone, b);
    expect(await number(phone, b)).toEqual(await number(a, b));

    // The site shows this one a browser of its own making in the place of the telephone.
    const spy = await madeUp();
    a.wire.lies = (answer) => ({ ...answer, browsers: answer.browsers.map((browser) => (browser.id === phone.id() ? { ...browser, key: spy.key } : browser)) });
    await a.acceptOwn([`${phone.id()} ${spy.key}`]);
    expect(await number(a, b)).toHaveLength(12);
    expect(await number(a, b)).not.toEqual(await number(phone, b));
  });

  it("that was compared vouches for the other side's browsers, and not for the own ones", async () => {
    const { a, b, unitA, unitB } = await neighbors();
    await a.look(b.account());
    const theirSecond = await browserOfUnit(unitB);
    const { conversation } = await a.look(b.account());
    // It comes while the number is on the screen.
    const ownSecond = await browserOfUnit(unitA);

    await a.confirm(conversation!);

    const view = await a.look(b.account());
    expect(view.conversation).toMatchObject({ news: null, compared: "changed" });
    expect(a.kept()!.known.get(b.account())!.keys).toContain(lineOf(theirSecond));
    expect(view.news.map(({ line }) => line)).toEqual([lineOf(ownSecond)]);
    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");
  });

  it("vouches for what it stood for when it was shown, and for nothing that came since", async () => {
    const { a, b, unitB } = await neighbors();
    const { conversation } = await a.look(b.account());
    const late = await browserOfUnit(unitB);

    await a.confirm(conversation!);

    const after = (await a.look(b.account())).conversation!;
    expect(after.compared).toBe("changed");
    expect(after.news!.browsers.map(({ line }) => line)).toEqual([lineOf(late)]);
  });

  it("is not there while the other side has no browser", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const other = b.account();
    await b.remove("all");

    expect((await a.look(other)).conversation).toMatchObject({ number: [], messages: [{ text: "Hello" }], person: { open: false } });
  });
});

describe("a clock that is wrong", () => {
  it.each([["two days behind", -2], ["two days ahead", 2]])("%s is said, and nothing is written by it", async (_, days) => {
    let now = Date.now();
    const { a, b } = await neighbors({ now: () => now });
    expect((await a.look(b.account())).wrongClock).toBe(false);
    now += days * DAY + 60_000 * days;

    expect((await a.look(b.account())).wrongClock).toBe(true);
    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("clock");
    expect(sends(a)).toEqual([]);
  });

  it("by a few hours is none: the day may differ by one around midnight", async () => {
    let now = Date.now();
    const { a } = await neighbors({ now: () => now });
    for (const hours of [-23, -12, 12, 23]) {
      now = Date.now() + hours * 60 * 60 * 1000;
      expect((await a.look()).wrongClock, `${hours} hours`).toBe(false);
    }
  });
});

describe("a site that does not answer as it should", () => {
  it("is not believed when it speaks to another account or browser, or gives this one another key", async () => {
    const { a, b } = await neighbors();
    const spy = await madeUp();
    const lies: ((answer: Look) => unknown)[] = [
      (answer) => ({ ...answer, account: b.account() }),
      (answer) => ({ ...answer, account: crypto.randomUUID() }),
      (answer) => ({ ...answer, browser: b.id() }),
      (answer) => ({ ...answer, browser: spy.id, browsers: answer.browsers.map((browser) => ({ ...browser, id: spy.id })) }),
      (answer) => ({ ...answer, browsers: [] }),
      (answer) => ({ ...answer, browsers: answer.browsers.map((browser) => ({ ...browser, key: spy.key })) }),
      () => ({}),
      () => ({ browsers: "none" }),
    ];
    const kept = structuredClone(a.kept()!.known);
    for (const lie of lies) {
      a.wire.lies = lie;
      // The page words whatever is not a refusal of its own as "failed".
      expect(await refusalOf(a.look()).catch(() => "failed")).toBe("failed");
      expect(await refusalOf(a.send(b.account(), "Hello")).catch(() => "failed")).toBe("failed");
    }
    expect(sends(a)).toEqual([]);
    expect(a.kept()!.known).toEqual(kept);
  });

  it("is asked so often and no more, when it goes on listing messages and handing over others", async () => {
    const { a, b } = await neighbors();
    await b.look(a.account());
    await b.send(a.account(), "Hello");
    let asked = 0;
    const [real] = (await (await past(a, { action: "look", with: b.account(), want: [sends(b)[0].id] })).json() as Look).conversation!.messages;
    a.wire.lies = (answer) => {
      asked++;
      const others = Array.from({ length: 3 }, () => ({ ...real, id: crypto.randomUUID() }));
      // One of them is always still to be asked for.
      return withConversation(answer, () => ({ messages: [...others, { ...real, id: crypto.randomUUID(), enc: undefined, sealed: undefined }] }));
    };

    await a.look(b.account());
    expect(asked).toBe(1 + (2 * MESSAGE_LIMITS.waiting) / MESSAGE_LIMITS.perAnswer);
  });

  it("lists a message and does not hand it over: it stays new, and is asked for again", async () => {
    const { a, b } = await neighbors();
    await b.look(a.account());
    await b.send(a.account(), "Hello");
    a.wire.lies = (answer) => withConversation(answer, ({ messages }) => ({ messages: messages.map(({ id, mine, browser, key }) => ({ id, mine, browser, key })) }));
    expect((await a.look(b.account())).conversation).toMatchObject({ messages: [], held: 0, unreadable: 0, person: { unread: 1 } });
    a.wire.lies = null;
    expect(await reads(a, b)).toEqual(["Hello"]);
  });
});

describe("a connection that breaks", () => {
  const lost = async (): Promise<Response> => {
    throw new TypeError("Failed to fetch");
  };

  it.each([
    ["no answer at all", lost],
    ["half an answer", async () => new Response('{"ok":', { status: 200 })],
    ["a gateway that gave up", async () => new Response("<h1>Bad gateway</h1>", { status: 502 })],
    ["the site's own failure", async () => Response.json({ error: "Something went wrong", reason: "failed" }, { status: 500 })],
  ])("after a message was stored (%s): the same one is handed in again, and stored once", async (_, answer) => {
    const { a, b } = await neighbors();
    let handedIn = 0;
    a.wire.meddle = async (asked, reach) => {
      const response = await reach();
      return asked.action === "send" && ++handedIn === 1 ? answer() : response;
    };

    await a.send(b.account(), "Hello");

    const [first, second] = sends(a);
    expect(sends(a)).toHaveLength(2);
    expect(second).toEqual(first);
    expect(await countMessages()).toMatchObject({ messages: 1, envelopes: 2 });
  });

  it("twice: the page says that it does not know", async () => {
    const { a, b } = await neighbors();
    a.wire.meddle = async (asked, reach) => (asked.action === "send" ? lost() : reach());

    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("unsure");
    expect(await countMessages()).toMatchObject({ messages: 0 });
  });

  it("while messages are turned on: the keys stay, and the next look or the next try finds out", async () => {
    const { b, unitA } = await neighbors();
    const page = await pageOfUnit(unitA);
    page.wire.meddle = async (_, reach) => (await reach(), lost());
    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("offline");
    expect(page.kept()!.own).toBeUndefined();
    page.wire.meddle = null;

    const before = await everyRow();
    await page.turnOn(PASSWORD);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect((await page.look()).browsers).toHaveLength(2);
    expect(await refusalOf(page.look(b.account()))).toBeNull();
  });

  it("before messages were turned on: the next try makes new keys", async () => {
    const { unitA } = await neighbors();
    const page = await pageOfUnit(unitA);
    page.wire.meddle = lost;
    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("offline");
    const { secret } = page.kept()!;
    page.wire.meddle = null;

    await page.turnOn(PASSWORD);
    expect(page.kept()!.secret).not.toBe(secret);
    expect((await page.look()).browsers).toHaveLength(2);
  });
});

describe("a browser that comes or goes while a message is written", () => {
  it("is looked for again, three times at most, and the text is the same message each time", async () => {
    const { a, b } = await neighbors();
    let refusals = 0;
    const refuse = async () => (refusals++, Response.json({ error: "x", reason: "browsers" }, { status: 409 }));
    a.wire.meddle = async (asked, reach) => {
      if (asked.action !== "send") return reach();
      if (refusals < 2) return refuse();
      return reach();
    };
    await a.send(b.account(), "The third time");
    expect(await countMessages()).toMatchObject({ messages: 1 });

    const ids: string[] = [];
    a.wire.meddle = async (asked, reach) => (asked.action === "send" ? (ids.push(asked.id!), refuse()) : reach());
    expect(await refusalOf(a.send(b.account(), "Never"))).toBe("browsers");
    expect(ids).toEqual([ids[0], ids[0], ids[0]]);
  });

  it("is no way for the site to get a text twice: it says that it did not take a message, and did", async () => {
    const { a, b } = await neighbors();
    let answered = 0;
    a.wire.meddle = async (asked, reach) => {
      const response = await reach();
      return asked.action === "send" && ++answered === 1 ? Response.json({ error: "x", reason: "browsers" }, { status: 409 }) : response;
    };

    await a.send(b.account(), "Once");

    expect(sends(a)).toHaveLength(2);
    expect(await reads(b, a)).toEqual(["Once"]);
    // Locked again, with keys that were not used before.
    const [first, second] = sends(a).map(({ envelopes }) => envelopes.map((envelope) => (envelope as { enc?: string }).enc));
    expect(new Set([...first, ...second]).size).toBe(4);
  });

  it("stops the message if it was added: it is shown first", async () => {
    const { a, b, unitB } = await neighbors();
    await a.look(b.account());
    let added: TestBrowser | null = null;
    a.wire.meddle = async (asked, reach) => {
      if (asked.action === "send" && !added) added = await browserOfUnit(unitB);
      return reach();
    };

    expect(await refusalOf(a.send(b.account(), "Hello"))).toBe("news");
    expect(sends(a)).toHaveLength(1);
    expect(await countMessages()).toMatchObject({ messages: 0 });
  });

  it("does not stop it if it was removed", async () => {
    const { a, b, unitB } = await neighbors();
    const phone = await browserOfUnit(unitB);
    await a.look(b.account());
    let removed = false;
    a.wire.meddle = async (asked, reach) => {
      if (asked.action === "send" && !removed) {
        removed = true;
        await b.remove(phone.id());
      }
      return reach();
    };

    await a.send(b.account(), "Hello");
    expect(sends(a).map(({ envelopes }) => envelopes.length)).toEqual([3, 2]);
    expect(await reads(b, a)).toEqual(["Hello"]);
  });
});

describe("what a browser keeps", () => {
  it("is nothing that leaves it: the private key cannot be read out, and only the public one is sent", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "Hello");
    const { privateKey, publicKey } = a.kept()!.keys;

    expect(privateKey.extractable).toBe(false);
    for (const format of ["jwk", "pkcs8", "raw"] as const) await expect(subtle.exportKey(format, privateKey)).rejects.toThrow();
    const add = JSON.parse(a.sent.find((body) => body.includes('"add"'))!) as object;
    expect(add).toEqual({ tag: a.tag, secret: a.kept()!.secret, action: "add", password: PASSWORD, key: toBase64url(publicKey), replace: false });
  });

  it("is no text of any message", async () => {
    const { a, b } = await neighbors();
    await a.send(b.account(), "zebra crossing");
    await reads(a, b);

    const record = a.kept()!;
    const plain = JSON.stringify({ ...record, keys: "", known: [...record.known], seen: [...record.seen] });
    expect(plain).not.toContain("zebra");
    expect(Object.keys(record).sort()).toEqual(["keys", "known", "own", "secret", "seen"]);
  });

  it("has to be kept: a browser that keeps nothing is refused before the site is told", async () => {
    const { unitA } = await neighbors();
    const forgetful = { ...memoryStore(), change: async () => undefined };
    const page = await pageOfUnit(unitA, { store: forgetful });

    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("storage");
    expect(page.sent).toEqual([]);
  });

  it("cannot be read or written: the page says so", async () => {
    const { unitA } = await neighbors();
    const broken = async (): Promise<never> => {
      throw new DOMException("denied", "SecurityError");
    };
    const page = await pageOfUnit(unitA, { store: { ...memoryStore(), read: broken, change: broken } });

    expect(await refusalOf(page.isOn())).toBe("storage");
    expect(await refusalOf(page.look())).toBe("storage");
    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("storage");
    expect(page.sent).toEqual([]);
  });

  it("is forgotten when the site says that the browser was removed, and not when it is out of reach", async () => {
    const { a, b, unitA } = await neighbors();
    const phone = await browserOfUnit(unitA);
    a.wire.meddle = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await refusalOf(a.look(b.account()))).toBe("offline");
    expect(a.kept()).toBeDefined();
    a.wire.meddle = null;
    await phone.remove(a.id());

    expect(await refusalOf(a.look(b.account()))).toBe("browser");
    expect(a.kept()).toBeUndefined();
    expect(await a.isOn()).toBe(false);
  });

  it("stays when another account has signed in since, in another tab", async () => {
    const { a, unitB } = await neighbors();
    const other = await pageOfUnit(unitB);
    // The page of 3A is still open; the cookie is 5B's by now.
    expect(await refusalOf(a.look())).toBeNull();
    a.wire.meddle = async (asked) => {
      const { status, body } = await other.raw({ ...asked });
      return Response.json(body, { status });
    };

    expect(await refusalOf(a.look())).toBe("session");
    expect(a.kept()).toBeDefined();
  });

  it("is one record for two tabs: what the one turned off the other does not go on using", async () => {
    const { b, unitA } = await neighbors();
    const store = memoryStore();
    const [one, two] = [await browserOfUnit(unitA, { store }), await pageOfUnit(unitA, { store })];
    // The second tab finds the first one's keys.
    expect(await two.isOn()).toBe(true);
    await two.turnOn(PASSWORD);
    expect((await two.look()).browsers.filter(({ here }) => here).map(({ id }) => id)).toEqual([one.id()]);

    // Turned off in the first while the second is looking.
    two.wire.meddle = async (_, reach) => {
      const response = await reach();
      two.wire.meddle = null;
      await one.remove(one.id());
      return response;
    };
    expect(await refusalOf(two.look(b.account()))).toBe("browser");
    expect(two.kept()).toBeUndefined();
  });

  it("is not touched by a tab that looked with the keys it had before", async () => {
    const { b, unitA } = await neighbors();
    const store = memoryStore();
    const [one, two] = [await browserOfUnit(unitA, { store }), await pageOfUnit(unitA, { store })];
    // Turned off and on again in the first while the second is looking.
    two.wire.meddle = async (_, reach) => {
      const response = await reach();
      two.wire.meddle = null;
      await one.remove(one.id());
      await one.turnOn(PASSWORD);
      return response;
    };

    expect(await refusalOf(two.look(b.account()))).toBe("browser");
    expect(two.kept()).toMatchObject({ known: new Map(), seen: new Set() });
    expect(two.kept()!.own).toBeUndefined();
    expect(await reads(two, b)).toEqual([]);
  });

  it("stays while another tab is turning messages on with it, and the site does not know it yet", async () => {
    const { unitA } = await neighbors();
    const store = memoryStore();
    const [one, two] = [await pageOfUnit(unitA, { store }), await pageOfUnit(unitA, { store })];
    let looked: unknown;
    one.wire.meddle = async (asked, reach) => {
      if (asked.action === "add") looked = await refusalOf(two.look());
      return reach();
    };

    await one.turnOn(PASSWORD);
    expect(looked).toBe("browser");
    expect((await two.look()).browsers.filter(({ here }) => here)).toHaveLength(1);
  });
});

describe("a text", () => {
  it("that is too long is refused before anything is asked", async () => {
    const { a, b } = await neighbors();
    const asked = a.sent.length;

    expect(await refusalOf(a.send(b.account(), "x".repeat(MESSAGE_LIMITS.text + 1)))).toBe("long");
    expect(a.sent).toHaveLength(asked);
    // As many as fit, of the letters that take the most room.
    const longest = "租".repeat(MESSAGE_LIMITS.text);
    await a.send(b.account(), longest);
    expect(await reads(b, a)).toEqual([longest]);
  });

  it("comes out as it went in: other letters, line breaks, tags, and signs that turn the direction", async () => {
    const { a, b } = await neighbors();
    const written = ["<img src=x onerror=alert(1)>", "one\n\ttwo\r\nthree", "שלום، مرحبا 👩🏽‍🔧", "\u202Eevil\u202C\0", "{name} & &amp;"];
    for (const text of written) await a.send(b.account(), text);
    expect(await reads(b, a)).toEqual(written);
  });
});

describe("the site keeps nothing that can be read", () => {
  it("not in a column of any table, not in the log, not in an answer, and not in another writing of the same bytes", async () => {
    const said = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const { a, b, rep, building, unitA } = await neighbors();
    // It is really looked for: the same search finds a text that is stored as it is.
    const known = "the-known-text of a message, 73519";
    const answers: string[] = [];
    for (const browser of [a, b, rep]) {
      browser.wire.meddle = async (_, reach) => {
        const response = await reach();
        answers.push(await response.clone().text());
        return response;
      };
    }

    await a.send(b.account(), known);
    expect(await reads(b, a)).toEqual([known]);
    await b.send(a.account(), known);
    await rep.send(a.account(), known);
    expect(await reads(a, rep)).toEqual([known]);
    await a.raw({ action: "send", id: "not an id", text: known });
    // While the database fails, too.
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error(`could not write "${known}"`));
    expect(await refusalOf(a.send(b.account(), known))).toBeNull();

    const everything = async () => [...(await everyRow()).values()].flatMap((row) => Object.values(row)).map(asBytes);
    const lookedThrough = await everything();
    expect(lookedThrough.length).toBeGreaterThan(100);
    expect(await countMessages()).toMatchObject({ messages: 4, envelopes: 8 });
    for (const form of formsOf(known)) {
      expect(lookedThrough.some((value) => value.includes(form)), `in the database, as ${form}`).toBe(false);
      expect(answers.some((answer) => answer.includes(form)), `in an answer, as ${form}`).toBe(false);
      expect(JSON.stringify(said.flatMap((spy) => spy.mock.calls)), "in the log").not.toContain(form);
    }
    // Nor the secret that stands for a browser.
    for (const browser of [a, b, rep]) for (const form of formsOf(browser.kept()!.secret)) expect(lookedThrough.some((value) => value.includes(form))).toBe(false);

    await createUnit(building.id, { label: "9Z", firstName: known });
    await prisma.unit.update({ where: { id: unitA.id }, data: { lastName: Buffer.from(`x${known}`).toString("base64") } });
    const now = await everything();
    expect(formsOf(known).filter((form) => now.some((value) => value.includes(form))).length).toBeGreaterThanOrEqual(2);
  });
});

/** A value of a column as text in which every byte is one letter. */
const asBytes = (value: unknown): string => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : Buffer.from(typeof value === "string" ? value : (JSON.stringify(value) ?? "")).toString("latin1"));

/** A text as it could stand in a row: as it is, in two bytes a letter, in hex, and in base64 from each of the three places it can begin at. */
function formsOf(text: string): string[] {
  const bytes = Buffer.from(text);
  const base64 = [0, 1, 2].map((offset) => {
    const whole = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64").replace(/=+$/, "");
    // The first and the last letters hold bits of what stands beside it.
    return whole.slice(offset === 0 ? 0 : offset + 1, -1);
  });
  return [bytes.toString("latin1"), Buffer.from(text, "utf16le").toString("latin1"), bytes.toString("hex"), bytes.toString("hex").toUpperCase(), ...base64, ...base64.map((form) => form.replaceAll("+", "-").replaceAll("/", "_"))];
}
