import { PUBLIC_KEY_BYTES, newKeyPair } from "./hpke";
import { SEALED_BYTES, browserName, fromBase64url, open, padded, safetyNumber, seal, toBase64url, type Browser } from "./message-crypto";
import { MESSAGE_LIMITS } from "./message-limits";
import type { Kept, Known, MessageStore } from "./message-store";
import type { GivenMessage, Look, Person } from "./messages";
import { calendarDay, newYorkLocal } from "./new-york-time";

// Messages in the browser: what is locked, opened, believed and refused. It is given the
// browser's cryptography, its storage and a way to ask the site, so that the tests run this
// very code against the real route. docs/messages-threat-model.md, "What a browser believes".
//
// What the site answers is not trusted for:
// - who holds a key. A browser of either side that its owner has not accepted here is `news`:
//   nothing is written until it is accepted, and what it wrote is held back. Only the first
//   time an account is looked at are its keys taken as they come, until the two sides
//   compare their safety number.
// - what an account is called, once it was accepted under a name. Another account under that
//   name is news as a whole, the first time as well.
// - what a message says, who wrote it and to whom: open() decides that.
//
// The text of a message is in the memory of this page and nowhere else: `opened`, and what
// the caller does with a View. Nothing here logs.

/** Why something was not done. The page has words for each: `messages_refused_<reason>`. */
const REASONS = ["offline", "unsure", "session", "browser", "password", "later", "account", "closed", "blocking", "full", "crowded", "changed", "browsers", "clock", "news", "long", "storage", "failed"] as const;
export type Reason = (typeof REASONS)[number];

export class Refused extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

const isRefused = (error: unknown, reason: Reason) => error instanceof Refused && error.reason === reason;

/** A browser that has not been accepted. `day`: when it was added, if the site says it is still there. */
export type Stranger = { line: string; id: string; name: string; day: string | null };

/** An account in the list. The names of one that takes no part any more are those it was accepted under. */
export type Listed = Omit<Person, "messages"> & { unread: number };

export type Conversation = {
  person: Listed;
  /** What has to be accepted before anything is written: browsers, another name than `before`, or all of it, if `another` account that is known here has this name. */
  news: { browsers: Stranger[]; before: { name: string | null; role: string | null } | null; another: boolean } | null;
  /** Oldest first, by the time each says it was written. */
  messages: { id: string; mine: boolean; at: number; text: string }[];
  /** How many were written in a browser that has not been accepted: they are not shown. */
  held: number;
  /** How many could not be opened. */
  unreadable: number;
  /** The safety number, in twelve groups. Empty if the other side has no browser, and while a browser of the own side is news. */
  number: string[];
  /** The browsers it stands for, on either side. */
  stands: { ours: string[]; theirs: string[] };
  /** "changed": it was compared, and a browser has been added on either side since. */
  compared: "yes" | "no" | "changed";
};

export type View = {
  /** The account's own browsers. */
  browsers: { id: string; name: string; day: string; here: boolean }[];
  /** Those of them that its owner has not said are its own. */
  news: Stranger[];
  email: boolean;
  /** The clock is more than a day off: nothing is written, and messages may not open. */
  wrongClock: boolean;
  people: Listed[];
  conversation: Conversation | null;
};

const DAY = 24 * 60 * 60 * 1000;
const lineOf = ({ id, key }: Browser) => `${id} ${key}`;
const browserOf = (line: string): Browser => ({ id: line.slice(0, line.indexOf(" ")), key: line.slice(line.indexOf(" ") + 1) });
const unique = (lines: string[]) => [...new Set(lines)];
const NOBODY: Known = { name: null, role: null, keys: [], former: [], compared: [] };

/** Which of `lines` have not been accepted. A browser that was there, went, and is there again has not: it may have been stolen. */
const strangers = ({ keys, former }: Known, current: string[], writers: string[]) => unique([...current.filter((line) => !keys.includes(line)), ...writers.filter((line) => !keys.includes(line) && !former.includes(line))]);

/**
 * Whether an account that is known here has the name of `person`, which is not. Which account is
 * 5B is for the site to say: a new one could take the place of the old, with other keys, and
 * would come for the first time. So does a new household, or whoever replaced a door code and
 * registered the unit. Admins without a name are told apart by their role, which is what is shown.
 */
const isNamesake = (known: Kept["known"], { name, role }: Person) => name !== null && [...known.values()].some((one) => one.name === name && (name !== "" || one.role === role));

/** Browsers that were accepted and are not there any more are only good for what they wrote. */
const settled = (known: Known, current: string[], both: string[]): Known => ({
  ...known,
  keys: known.keys.filter((line) => current.includes(line)),
  former: unique([...known.former, ...known.keys.filter((line) => !current.includes(line))]),
  compared: known.compared.filter((line) => both.includes(line)),
});

export function messageClient({ tag, store, subtle, ask, now = Date.now }: { tag: string; store: MessageStore; subtle: SubtleCrypto; ask: (body: string) => Promise<Response>; now?: () => number }) {
  // Messages that were opened, by the conversation they were opened in and their id. A message
  // the site lists in another conversation as well is not in here for that one: it is opened
  // again, as what the site says it is, and fails.
  const opened = new Map<string, { mine: boolean; writer: string; message: { text: string; at: number } | null }>();
  const openedIn = (other: string, id: string) => opened.get(`${other} ${id}`);

  // ─── The site and the browser's storage ─────────────────

  async function request<T>(secret: string, body: object): Promise<T> {
    const response = await ask(JSON.stringify({ tag, secret, ...body })).catch(() => {
      throw new Refused("offline");
    });
    const answer = await response.json().catch(() => null);
    if (response.ok && answer) return answer as T;
    // The connection broke in the middle of it, or the site gave up, or what stands before it:
    // what was asked for may have been done.
    if (response.ok || response.status >= 500) throw new Refused("offline");
    const reason = REASONS.find((known) => known === answer?.reason);
    // The route always says why it refuses. Another 404 is the site's own: messages do not exist for this account any more.
    throw new Refused(reason ?? (response.status === 404 ? "session" : "failed"));
  }

  const stored = <T>(work: Promise<T>): Promise<T> =>
    work.catch(() => {
      throw new Refused("storage");
    });
  const read = () => stored(store.read(tag));
  const change = (how: (kept: Kept | undefined) => Kept | undefined) => stored(store.change(tag, how));
  /** Forgets the keys that go with `secret`, and none that took their place meanwhile. */
  const forget = (secret: string) => change((kept) => (kept?.secret === secret ? undefined : kept));

  // ─── Looking ────────────────────────────────────────────

  /**
   * What the site says now, checked as far as it can be, with every message of the
   * conversation with `other` opened. What was learnt is written down before anything is
   * decided by it.
   */
  async function fresh(other?: string): Promise<{ kept: Kept; answer: Look }> {
    const kept = await read();
    if (!kept) throw new Refused("browser");
    const publicKey = toBase64url(kept.keys.publicKey);
    const lookFor = async (want: string[]) => {
      const answer = await request<Look>(kept.secret, { action: "look", with: other, want });
      // The same account and browser as the first time, and this browser listed with its own key.
      const { account, browser } = kept.own ?? answer;
      if (answer.account !== account || answer.browser !== browser || !answer.browsers.some(({ id, key }) => id === browser && key === publicKey)) throw new Refused("failed");
      // And it is not among those to write to, under a neighbor's name: whoever accepted "their"
      // new browser would have accepted it for the own account, and written to it for ever.
      if (answer.people.some((person) => person.account === account)) throw new Refused("failed");
      return answer;
    };

    let answer: Look;
    try {
      answer = await lookFor([]);
      // As many rounds as an account may have messages for, and no more: a site that goes on listing others is not followed.
      for (let round = 0; other !== undefined && round < (2 * MESSAGE_LIMITS.waiting) / MESSAGE_LIMITS.perAnswer; round++) {
        const want = (answer.conversation?.messages ?? []).map(({ id }) => id).filter((id) => !openedIn(other, id));
        if (want.length === 0) break;
        const more = await lookFor(want.slice(0, MESSAGE_LIMITS.perAnswer));
        const given = more.conversation?.messages.filter(({ id, enc }) => enc !== undefined && !openedIn(other, id)) ?? [];
        // It lists messages and does not hand them over: try again another time.
        if (given.length === 0) break;
        await Promise.all(given.map((message) => openOne(kept, more, other, message)));
        answer = more;
      }
    } catch (error) {
      // Removed: from another browser of the account, or by a new password. Keys the site has
      // not confirmed yet may be those another tab is turning messages on with: they stay.
      if (isRefused(error, "browser") && kept.own) await forget(kept.secret);
      throw error;
    }

    const after = await change((current) => (current?.secret === kept.secret ? remember(current, answer, other) : current));
    // Another tab has turned messages off here, or off and on again, in the meantime.
    if (after?.secret !== kept.secret) throw new Refused("browser");
    return { kept: after, answer };
  }

  async function openOne(kept: Kept, { account, browser }: Look, other: string, { id, mine, browser: writer, key, enc, sealed }: GivenMessage): Promise<void> {
    const course = mine ? { id, from: account, to: other } : { id, from: other, to: account };
    const envelope = { enc: fromBase64url(enc, PUBLIC_KEY_BYTES), sealed: fromBase64url(sealed, SEALED_BYTES) };
    const message = envelope.enc && envelope.sealed ? await open(subtle, course, { id: writer, key }, { id: browser, keys: kept.keys }, { enc: envelope.enc, sealed: envelope.sealed }, now()) : null;
    opened.set(`${other} ${id}`, { mine, writer: lineOf({ id: writer, key }), message });
  }

  /** The browsers that wrote those messages of the conversation with `other` that could be opened, on one side. */
  const writersOf = (answer: Look, other: string | undefined, mine: boolean) =>
    other === undefined ? [] : unique((answer.conversation?.messages ?? []).map(({ id }) => openedIn(other, id)).flatMap((one) => (one?.message && one.mine === mine ? [one.writer] : [])));

  /** What this browser remembers after a look. */
  function remember(kept: Kept, answer: Look, other?: string): Kept {
    const known = new Map(kept.known);
    const own = kept.own ?? { account: answer.account, browser: answer.browser };
    const ours = answer.browsers.map(lineOf);
    // Of the account's own browsers this one alone is accepted to begin with: the others are for its owner to say.
    const self = known.get(own.account) ?? { ...NOBODY, keys: [lineOf({ id: own.browser, key: toBase64url(kept.keys.publicKey) })] };
    known.set(own.account, settled(self, ours, ours));

    const person = answer.people.find(({ account }) => account === other);
    let seen = kept.seen;
    if (other !== undefined && person && answer.conversation) {
      const theirs = answer.conversation.browsers.map(lineOf);
      // The first time: taken as it comes. Comparing the safety number is what makes up for that.
      // A namesake is not: nothing is written down of it before it is accepted.
      const first = isNamesake(known, person) ? undefined : { ...NOBODY, name: person.name, role: person.role, keys: unique([...theirs, ...writersOf(answer, other, false)]) };
      const before = known.get(other) ?? first;
      const after = before ? settled(before, theirs, [...ours, ...theirs]) : NOBODY;
      if (before) known.set(other, after);
      // One that cannot be opened has been told of as well. One that is held back is still to be read.
      const told = person.messages.filter((id) => {
        const one = openedIn(other, id);
        return one && (!one.message || isShown(after, one));
      });
      const listed = new Set(answer.people.flatMap(({ messages }) => messages));
      seen = new Set([...kept.seen, ...told].filter((id) => listed.has(id)));
    }
    return { ...kept, own, known, seen };
  }

  /** Whether a message is shown: it was opened, and `known`, the side that wrote it, has accepted the browser it was written in. */
  const isShown = ({ keys, former }: Known, one: ReturnType<typeof openedIn>) => Boolean(one?.message && (keys.includes(one.writer) || former.includes(one.writer)));

  // ─── What the page shows ────────────────────────────────

  const named = async (lines: string[], days: Map<string, string>): Promise<Stranger[]> => Promise.all(lines.map(async (line) => ({ line, id: browserOf(line).id, name: await browserName(subtle, browserOf(line)), day: days.get(line) ?? null })));

  /** The day in New York by this browser's clock and by the site's, compared. */
  const isClockWrong = ({ today }: Look) => Math.abs(calendarDay(newYorkLocal(new Date(now())).slice(0, 10))!.getTime() - (calendarDay(today)?.getTime() ?? 0)) > DAY;

  const ownNews = (kept: Kept, answer: Look, other?: string) => strangers(kept.known.get(answer.account) ?? NOBODY, answer.browsers.map(lineOf), writersOf(answer, other, true));

  /** What is to be accepted of the other side, or null. After a look, only a namesake is not known. */
  function newsOf(kept: Kept, answer: Look, person: Person): { lines: string[]; before: { name: string | null; role: string | null } | null; another: boolean } | null {
    const known = kept.known.get(person.account);
    const lines = strangers(known ?? NOBODY, answer.conversation!.browsers.map(lineOf), writersOf(answer, person.account, false));
    const renamed = known !== undefined && person.name !== null && (person.name !== known.name || person.role !== known.role);
    return lines.length > 0 || renamed || !known ? { lines, before: renamed ? { name: known.name, role: known.role } : null, another: !known } : null;
  }

  function listed(kept: Kept, { messages, ...person }: Person): Listed {
    const known = kept.known.get(person.account);
    const names = person.name === null && known ? { name: known.name, role: known.role } : {};
    return { ...person, ...names, unread: messages.filter((id) => !kept.seen.has(id)).length };
  }

  async function conversationIn(kept: Kept, answer: Look, person: Person): Promise<Conversation> {
    const { browsers, messages } = answer.conversation!;
    const [self, known] = [kept.known.get(answer.account) ?? NOBODY, kept.known.get(person.account) ?? NOBODY];
    const news = newsOf(kept, answer, person);
    const stands = { ours: answer.browsers.map(lineOf), theirs: browsers.map(lineOf) };
    // With a browser in it that the account's own side has not looked at, it would vouch for that one as well.
    const isReady = browsers.length > 0 && ownNews(kept, answer, person.account).length === 0;
    // Each message once, however often the site lists it.
    const all = unique(messages.map(({ id }) => id)).flatMap((id) => {
      const one = openedIn(person.account, id);
      return one ? [{ id, ...one }] : [];
    });
    const shown = all.filter((one) => isShown(one.mine ? self : known, one));
    return {
      person: listed(kept, person),
      news: news && { browsers: await named(news.lines, new Map()), before: news.before, another: news.another },
      messages: shown.map(({ id, mine, message }) => ({ id, mine, ...message! })).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)),
      held: all.filter(({ message }) => message).length - shown.length,
      unreadable: all.filter(({ message }) => !message).length,
      number: isReady ? await safetyNumber(subtle, answer.browsers, browsers) : [],
      stands,
      compared: known.compared.length === 0 ? "no" : [...stands.ours, ...stands.theirs].every((line) => known.compared.includes(line)) ? "yes" : "changed",
    };
  }

  async function look(other?: string): Promise<View> {
    const { kept, answer } = await fresh(other);
    const days = new Map(answer.browsers.map((browser) => [lineOf(browser), browser.day]));
    const person = answer.people.find(({ account }) => account === other);
    return {
      browsers: await Promise.all(answer.browsers.map(async ({ id, key, day }) => ({ id, name: await browserName(subtle, { id, key }), day, here: id === answer.browser }))),
      news: await named(ownNews(kept, answer, other), days),
      email: answer.email,
      wrongClock: isClockWrong(answer),
      people: answer.people.map((one) => listed(kept, one)),
      conversation: person && answer.conversation ? await conversationIn(kept, answer, person) : null,
    };
  }

  // ─── Writing ────────────────────────────────────────────

  /** Locks `text` for every browser of both sides and hands it in. Refused while there is news. */
  async function send(other: string, text: string): Promise<void> {
    if (text.length > MESSAGE_LIMITS.text) throw new Refused("long");
    // One id and one time for a text, however often it is locked again below. A site that says
    // it did not take a message, and did, could otherwise show the text twice.
    const id = crypto.randomUUID();
    const plaintext = padded(text, now());
    for (let attempt = 1; ; attempt++) {
      const { kept, answer } = await fresh(other);
      const person = answer.people.find(({ account }) => account === other);
      if (isClockWrong(answer)) throw new Refused("clock");
      if (!person?.open || !answer.conversation) throw new Refused("closed");
      if (newsOf(kept, answer, person) || ownNews(kept, answer, other).length > 0) throw new Refused("news");

      const course = { id, from: answer.account, to: other };
      const readers = [...answer.browsers, ...answer.conversation.browsers];
      const envelopes = await Promise.all(
        readers.map(async (reader) => {
          const { enc, sealed } = await seal(subtle, course, { id: answer.browser, keys: kept.keys }, reader, plaintext);
          return { browser: reader.id, enc: toBase64url(enc), sealed: toBase64url(sealed) };
        }),
      );
      try {
        return await handIn(kept.secret, { action: "send", id, to: other, envelopes });
      } catch (error) {
        // A browser came or went since the look above: look again, and stop if it is one to accept.
        if (!isRefused(error, "browsers") || attempt === 3) throw error;
      }
    }
  }

  /** The same message again if no answer came: the site stores it once, by its id. */
  async function handIn(secret: string, message: object): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await request(secret, message);
        return;
      } catch (error) {
        if (!isRefused(error, "offline")) throw error;
        if (attempt === 2) throw new Refused("unsure");
      }
    }
  }

  // ─── What the account's owner decides ───────────────────

  /** Accepts the browsers `lines` of an account, and what it is called: both as they were shown. */
  async function accept(account: string, lines: string[], called: { name: string | null; role: string | null }): Promise<void> {
    await change((kept) => kept && { ...kept, known: new Map(kept.known).set(account, accepted(kept, account, lines, called)) });
  }

  const accepted = (kept: Kept, account: string, lines: string[], called?: { name: string | null; role: string | null }): Known => {
    const known = kept.known.get(account) ?? NOBODY;
    return { ...known, ...called, keys: unique([...known.keys, ...lines]) };
  };

  /** Accepts the browsers of the account's own, which its owner says are theirs. */
  async function acceptOwn(lines: string[]): Promise<void> {
    await change((kept) => kept?.own && { ...kept, known: new Map(kept.known).set(kept.own.account, accepted(kept, kept.own.account, lines)) });
  }

  /** The two sides have compared the number that was shown, and it was the same. */
  async function confirm({ person: { account, name, role }, stands }: Conversation): Promise<void> {
    // It says that both sides were told of the same keys. Whether the account's own are its own
    // only its owner knows: those are accepted by acceptOwn() before there is a number, and not by this.
    await change((kept) => kept && { ...kept, known: new Map(kept.known).set(account, { ...accepted(kept, account, stands.theirs, { name, role }), compared: [...stands.ours, ...stands.theirs] }) });
  }

  async function own(body: object): Promise<void> {
    const kept = await read();
    if (!kept) throw new Refused("browser");
    await request(kept.secret, body);
  }

  /** Turns messages on in this browser. `replace`: and off in every other one of the account. */
  async function turnOn(password: string, replace = false): Promise<void> {
    // Another tab has done it, or an earlier try did and its answer was lost.
    const earlier = await read();
    if (earlier) {
      try {
        await fresh();
        return;
      } catch (error) {
        if (!isRefused(error, "browser")) throw error;
        await forget(earlier.secret);
      }
    }
    const kept: Kept = { secret: toBase64url(crypto.getRandomValues(new Uint8Array(32))), keys: await newKeyPair(subtle), known: new Map(), seen: new Set() };
    // Written down and read again before the site is told: a browser that keeps nothing would lose every message.
    await change((current) => current ?? kept);
    if ((await read())?.secret !== kept.secret) throw new Refused("storage");
    try {
      await request(kept.secret, { action: "add", password, key: toBase64url(kept.keys.publicKey), replace });
    } catch (error) {
      // With no answer the site may have done it: the keys stay, and the next look finds out.
      if (!isRefused(error, "offline")) await forget(kept.secret);
      throw error;
    }
  }

  /** Removes a browser of the account, or all of them. This one's keys are forgotten once the site has done it. */
  async function remove(browser: string | "all"): Promise<void> {
    const kept = await read();
    if (!kept) throw new Refused("browser");
    await request(kept.secret, { action: "remove", browser });
    if (browser === "all" || browser === kept.own?.browser) await forget(kept.secret);
  }

  return {
    /** Whether this browser has keys for the account. */
    isOn: async () => (await read()) !== undefined,
    turnOn,
    look,
    send,
    accept,
    acceptOwn,
    confirm,
    remove,
    deleteConversation: (account: string) => own({ action: "delete", account }),
    block: (account: string, on: boolean) => own({ action: "block", account, on }),
    email: (on: boolean) => own({ action: "email", on }),
    /** Lets go of every message that was opened. */
    clear: () => opened.clear(),
  };
}

export type MessageClient = ReturnType<typeof messageClient>;
