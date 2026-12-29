import { createHash } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { sendMessageNotice } from "./email";
import type { Bytes } from "./hpke";
import { fromBase64url, toBase64url, type Browser, type Envelope } from "./message-crypto";
import { MESSAGE_LIMITS } from "./message-limits";
import { calendarDay, newYorkLocal } from "./new-york-time";
import { passwordMatches } from "./passwords";
import { can, resolveRole, roleStamp } from "./permissions";
import { MEMBERSHIP_ROLE, ownMembership } from "./roles";

// Messages between two accounts of one building, which the server keeps and cannot read.
// docs/messages-threat-model.md says what is locked how, and what these rows still tell.
// This file is the only one that touches the five tables: tests/b14-messages.test.ts fails
// if another one under src/ names them.
//
// 1. Who takes part: mayMessage(). A unit, and an admin whose role holds "messages". For
//    everybody else there is nothing here, and nothing says that there could be.
// 2. A session reads nothing by itself. A request also shows the secret of a browser that
//    was added with the account's password: askerOf(). A door code gives a session, and no
//    such secret.
// 3. Who exists for whom, with which keys: peopleOf(). Which messages exist: messageWhere().
//    These two are THE rule. An id a request names is looked for in them, and nowhere else.
// 4. An account is a household's or a role's, and ends with it: endMessages().
// 5. While a message is being stored no account and no browser comes or goes: together() and
//    alone(), below.
// 6. Nothing here is logged, and nothing is recorded in the audit log.

type Session = NonNullable<SessionData>;
type Db = Prisma.TransactionClient;

// Two locks on one number, held until the transaction ends. Messages are stored at the same
// time as each other, and not while accounts or browsers are added, removed or cleared away:
// what a message was checked against is still so when it is stored. Always taken after the row
// of the unit or the admin, where one is locked as well, and before anything in the five tables.
const together = (tx: Db) => tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('tenantnet messages'))`;
const alone = (tx: Db) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tenantnet messages'))`;

/** Whether messages exist for whoever is signed in. A system admin is on the tenant side and takes no part. */
export const mayMessage = (session: Session): boolean => session.type === "unit" || can(session, "messages");

// ─── Days ────────────────────────────────────────────────

/** The day in New York, `ago` days back. Days are all this file writes down. */
function newYorkDate(ago = 0): Date {
  const today = calendarDay(newYorkLocal(new Date()).slice(0, 10))!;
  return new Date(today.getTime() - ago * 24 * 60 * 60 * 1000);
}

const written = (day: Date) => day.toISOString().slice(0, 10);

// ─── Who asks ────────────────────────────────────────────

/** A browser of the account that is signed in: what reads and writes messages. */
export type Asker = { account: string; buildingId: string; browser: string; household: boolean };

/** A browser's secret as it travels: 32 random bytes, in base64url. Only its SHA-256 is stored. */
export const isSecret = (value: unknown): value is string => fromBase64url(value, 32) !== null;
/** Those of the values in a request that are secrets. An account has few browsers, and an admin few buildings. */
export const secretsIn = (value: unknown): string[] => (Array.isArray(value) ? value.slice(0, 100).filter(isSecret) : []);

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

// What is read of an account to know whose it is and whether it lasts.
const ACCOUNT = {
  id: true,
  buildingId: true,
  unitId: true,
  ownerSince: true,
  unit: { select: { label: true, floor: true, letter: true, isRegistered: true, qrTokenCreatedAt: true } },
  membership: { select: { adminId: true, ...MEMBERSHIP_ROLE, admin: { select: { name: true, isSystemAdmin: true } } } },
} satisfies Prisma.MessageAccountSelect;

type StoredAccount = Prisma.MessageAccountGetPayload<{ select: typeof ACCOUNT }>;

/**
 * Whether an account is still somebody's: the household that turned messages on still has the
 * unit, or the admin still has a role there that holds "messages". Prisma cannot compare the
 * columns of two tables, so this is asked of the rows.
 */
function lasts({ ownerSince, unit, membership }: StoredAccount): boolean {
  if (unit) return unit.isRegistered && ownerSince?.getTime() === unit.qrTokenCreatedAt.getTime();
  return membership !== null && !membership.admin.isSystemAdmin && can({ type: "admin", ...resolveRole(membership) }, "messages");
}

/**
 * The browser that `secret` belongs to, if it is one of the account that is signed in, in the
 * building the session is in. Null for everything else, and the caller is not told what else.
 */
export async function askerOf(session: Session, secret: string): Promise<Asker | null> {
  const { buildingId } = session;
  if (!mayMessage(session) || !buildingId) return null;
  const owner = session.type === "unit" ? { unitId: session.unitId, ownerSince: session.since } : { membership: { adminId: session.adminId } };
  const browser = await prisma.messageBrowser.findFirst({ where: { secretHash: hashOf(secret), account: { buildingId, ...owner } }, select: { id: true, accountId: true } });
  return browser && { account: browser.accountId, buildingId, browser: browser.id, household: session.type === "unit" };
}

/**
 * The names under which a browser keeps the keys of the account that is signed in: one for a
 * household, one for each building an admin has a role in, so that signing out finds them all.
 * They say which account it is and not whether it writes messages: a door code gives a session
 * as well. In a building where messages do not exist for an admin there are none, whatever it
 * is elsewhere.
 */
export async function messageTags(session: Session): Promise<string[]> {
  if (!mayMessage(session)) return [];
  if (session.type === "unit") return [tagOf(`${session.unitId} ${session.since.toISOString()}`)];
  const memberships = await prisma.adminMembership.findMany({ where: { adminId: session.adminId }, select: { id: true } });
  return memberships.map(({ id }) => tagOf(id));
}

/** The one of them for the building the session is in, or null where messages do not exist. */
export async function messageTag(session: Session): Promise<string | null> {
  if (!mayMessage(session)) return null;
  if (session.type === "unit") return (await messageTags(session))[0];
  const membership = await ownMembership(session);
  return membership && tagOf(membership.id);
}

const tagOf = (owner: string) => createHash("sha256").update(`tenantnet messages tag v1\n${owner}`).digest("base64url");

// ─── THE rule ────────────────────────────────────────────

/**
 * Which messages exist for `me`: those its account wrote or was sent, in its building, not
 * older than they are kept, of which one of its browsers still holds a copy. With `other`,
 * those between the two. Nobody else's exist for anyone, a tenant rep or a system admin
 * included.
 */
export function messageWhere(me: Asker, other?: string): Prisma.SealedMessageWhereInput {
  return { ...ofAccount(me, other), day: { gte: newYorkDate(MESSAGE_LIMITS.days) }, envelopes: { some: { browser: { accountId: me.account }, ...A_COPY } } };
}

/** What `me`'s account wrote or was sent, whatever has become of it: to delete it, and for messageWhere(). */
const ofAccount = (me: Asker, other?: string): Prisma.SealedMessageWhereInput => ({
  buildingId: me.buildingId,
  OR: [
    { fromId: me.account, ...(other !== undefined && { toId: other }) },
    { toId: me.account, ...(other !== undefined && { fromId: other }) },
  ],
});

/** An envelope with something in it. An empty one is there for the writer's sake alone: see take(). */
const A_COPY = { sealed: { not: null } } satisfies Prisma.SealedEnvelopeWhereInput;

/** Another account, as `me` is shown it. */
export type Person = {
  account: string;
  /** A household, or an admin in a role. */
  household: boolean;
  /** The unit's label, or the admin's name, which may be empty. Null for an admin who takes no part any more: the server names nobody. */
  name: string | null;
  /** The admin's role, as roleStamp() writes one. */
  role: string | null;
  /** It can be written to: it is still somebody's, with messages turned on in a browser. */
  open: boolean;
  /** Its unit has another account by now, which is on the list as well. */
  earlier: boolean;
  /** `me` does not want to be written to by it. */
  blocked: boolean;
  /** The messages it wrote of which this browser holds a copy. */
  messages: string[];
};

/**
 * Who exists for `me`: the accounts of its building that have messages turned on, and those
 * it has messages with. Never another admin for an admin. That an account blocked `me` is not
 * said here or anywhere: it is listed as before. Nobody, once the browser that asks is gone:
 * a request may still be running when its account ends.
 */
export async function peopleOf(me: Asker): Promise<Person[]> {
  const [here, accounts, messages] = await Promise.all([
    isThere(prisma, me),
    prisma.messageAccount.findMany({
      where: { buildingId: me.buildingId, id: { not: me.account }, ...(!me.household && { unitId: { not: null } }) },
      select: { ...ACCOUNT, _count: { select: { browsers: true } }, blockedBy: { where: { blockerId: me.account }, select: { id: true } } },
    }),
    prisma.sealedMessage.findMany({ where: messageWhere(me), select: { id: true, fromId: true, toId: true, envelopes: { where: { browserId: me.browser }, select: { id: true } } } }),
  ]);
  if (!here) return [];
  const open = new Set(accounts.filter((account) => account._count.browsers > 0 && lasts(account)).map(({ id }) => id));

  return accounts
    .filter(({ id }) => open.has(id) || messages.some(({ fromId, toId }) => fromId === id || toId === id))
    .sort((a, b) => Number(a.unit !== null) - Number(b.unit !== null) || (a.unit?.floor ?? 0) - (b.unit?.floor ?? 0) || (a.unit?.letter ?? a.id).localeCompare(b.unit?.letter ?? b.id))
    .map((account) => {
      const { id, unit, membership } = account;
      const named = membership !== null && lasts(account);
      return {
        account: id,
        household: unit !== null,
        name: unit ? unit.label : named ? (membership.admin.name ?? "") : null,
        role: named ? roleStamp(resolveRole(membership)) : null,
        open: open.has(id),
        earlier: unit !== null && !lasts(account) && accounts.some((later) => later.unitId === account.unitId && open.has(later.id)),
        blocked: account.blockedBy.length > 0,
        messages: messages.filter(({ fromId, envelopes }) => fromId === id && envelopes.length > 0).map((message) => message.id),
      };
    });
}

const personOf = async (me: Asker, account: string) => (await peopleOf(me)).find((person) => person.account === account);
const isThere = async (db: Db, { account, browser }: Asker) => (await db.messageBrowser.count({ where: { id: browser, accountId: account } })) > 0;

/** The browsers of an account that exists for whoever asks, with their public keys. */
const browsersOf = (account: string, db: Db = prisma) => db.messageBrowser.findMany({ where: { accountId: account }, select: { id: true, publicKey: true, addedOn: true }, orderBy: { id: "asc" } });

// ─── Reading ─────────────────────────────────────────────

/** A message as a browser is given it. `enc` and `sealed` only if the browser asked for them. */
export type GivenMessage = { id: string; mine: boolean; browser: string; key: string; enc?: string; sealed?: string };

/** What a browser is told each time it looks. */
export type Look = {
  /** The day in New York, so that a browser whose clock is wrong can say so. */
  today: string;
  account: string;
  browser: string;
  /** The account's own browsers, this one included, and the day each was added. */
  browsers: (Browser & { day: string })[];
  email: boolean;
  people: Person[];
  /** The conversation that was asked for. */
  conversation?: {
    /** The browsers of the other account, with their keys. None if it cannot be written to. */
    browsers: Browser[];
    /** Every message this browser holds a copy of, in no order. */
    messages: GivenMessage[];
  };
};

/**
 * Everything a browser shows: its account, who can be written to, and the conversation with
 * `other`, with the envelopes of the messages in `want`. Null when `other` does not exist
 * for `me`. A message in `want` that is not of this conversation, or of which this browser
 * has no copy, is left out like one that does not exist.
 */
export async function look(me: Asker, other: string | undefined, want: readonly string[]): Promise<Look | null> {
  const [account, own, people] = await Promise.all([
    prisma.messageAccount.findUnique({ where: { id: me.account }, select: { wantsEmail: true } }),
    browsersOf(me.account),
    peopleOf(me),
  ]);
  if (!account) return null;
  const shown = {
    today: written(newYorkDate()),
    account: me.account,
    browser: me.browser,
    browsers: own.map(({ id, publicKey, addedOn }) => ({ id, key: toBase64url(publicKey), day: written(addedOn) })),
    email: account.wantsEmail,
    people,
  };
  if (other === undefined) return shown;
  const person = people.find((one) => one.account === other);
  if (!person) return null;

  const messages = await prisma.sealedMessage.findMany({
    where: { AND: [messageWhere(me, other), { envelopes: { some: { browserId: me.browser } } }] },
    select: { id: true, fromId: true, browserId: true, browserKey: true },
  });
  const envelopes = await prisma.sealedEnvelope.findMany({ where: { browserId: me.browser, messageId: { in: [...want] } }, select: { messageId: true, enc: true, sealed: true } });
  const envelopeOf = new Map(envelopes.map(({ messageId, enc, sealed }) => [messageId, enc && sealed && { enc: toBase64url(enc), sealed: toBase64url(sealed) }]));
  return {
    ...shown,
    conversation: {
      browsers: person.open ? (await browsersOf(other)).map(({ id, publicKey }) => ({ id, key: toBase64url(publicKey) })) : [],
      messages: messages.map(({ id, fromId, browserId, browserKey }) => ({ id, mine: fromId === me.account, browser: browserId, key: toBase64url(browserKey), ...envelopeOf.get(id) })),
    },
  };
}

// ─── Writing ─────────────────────────────────────────────

/** A message as a browser hands it in: an envelope for each browser of the two accounts. */
export type HandedIn = { id: string; to: string; envelopes: (Envelope & { browser: string })[] };

/**
 * Why a message was not taken. "browsers": it is not locked for exactly the browsers the two
 * accounts have now. "closed": the other account cannot be written to any more. "blocking":
 * `me` blocked it. "full": `me` holds as many messages to it as one account may.
 */
export type NotTaken = "browsers" | "closed" | "blocking" | "full";

/**
 * Stores a message, once: the same one handed in again is answered as the first time.
 * Null when `to` does not exist for `me`. Whoever blocked `me` gets no copy, and `me` is not
 * told: the same rows are stored as always, and that account's envelopes are left empty. `me`
 * can find out which rows there are, by deleting its own copies and handing the same message
 * in again. So a block may never change which rows there are, here or in sweep(). What follows
 * a stored message is in afterMessage(), once the answer is out.
 */
export async function take(me: Asker, { id, to, envelopes }: HandedIn): Promise<"stored" | NotTaken | null> {
  const person = await personOf(me, to);
  if (!person) return null;
  const stored = { id, buildingId: me.buildingId, fromId: me.account, toId: to, browserId: me.browser };

  return prisma.$transaction(async (tx) => {
    await together(tx);
    // Before anything that may have changed since it was stored the first time.
    if ((await tx.sealedMessage.count({ where: stored })) > 0) return "stored";
    if (person.blocked) return "blocking";

    // An account that has ended has no browsers: endMessages() removed them inside alone().
    const own = await browsersOf(me.account, tx);
    const others = await browsersOf(to, tx);
    if (!person.open || others.length === 0) return "closed";
    const writer = own.find((browser) => browser.id === me.browser);
    const current = [...own, ...others].map((browser) => browser.id).sort();
    if (!writer || envelopes.map(({ browser }) => browser).sort().join() !== current.join()) return "browsers";

    // Counted over the copies `me` holds: over all of them it would tell when the other side
    // deletes its own.
    if ((await tx.sealedMessage.count({ where: { AND: [messageWhere(me, to), { fromId: me.account }] } })) >= MESSAGE_LIMITS.waiting) return "full";

    // The writer's browser is written down with its key, so that what it wrote can be opened
    // after it is gone. The same request twice at once: the second waits here, and then finds
    // the first. An id that is another message's is refused, and the writer takes a new one.
    const { count } = await tx.sealedMessage.createMany({ data: [{ ...stored, day: newYorkDate(), browserKey: writer.publicKey }], skipDuplicates: true });
    if (count === 0) return (await tx.sealedMessage.count({ where: stored })) > 0 ? "stored" : "browsers";

    const refused = (await tx.messageBlock.count({ where: { blockerId: to, blockedId: me.account } })) > 0;
    const empty = (browser: string) => refused && others.some((theirs) => theirs.id === browser);
    await tx.sealedEnvelope.createMany({ data: envelopes.map(({ browser, enc, sealed }) => ({ messageId: id, browserId: browser, ...(empty(browser) ? { enc: null, sealed: null } : { enc, sealed }) })) });
    return "stored";
  });
}

/**
 * What follows a stored message, once whoever wrote it has the answer: how long this takes
 * would tell a writer that it is blocked. The account the message is for is emailed, if it
 * asked for that and was given a copy: that there is a message on the site, and not from
 * whom. At most once a day, New York time. Then old messages are cleared away.
 */
export async function afterMessage(id: string): Promise<void> {
  // Asked in one question: a browser may be removed while this runs.
  const reader = await prisma.messageAccount.findFirst({ where: { received: { some: { id } }, browsers: { some: { envelopes: { some: { messageId: id, ...A_COPY } } } } }, select: { id: true } });
  if (reader) await tell(reader.id);
  await clearOldMessages();
}

async function tell(account: string): Promise<void> {
  const today = newYorkDate();
  // One statement: of two messages that arrive at once, one finds the day still free.
  const { count } = await prisma.messageAccount.updateMany({
    where: { id: account, wantsEmail: true, OR: [{ emailedOn: null }, { emailedOn: { lt: today } }] },
    data: { emailedOn: today },
  });
  if (count === 0) return;
  const told = await prisma.messageAccount.findUnique({
    where: { id: account },
    select: { ...ACCOUNT, unit: { select: { ...ACCOUNT.unit.select, email: true } }, membership: { select: { ...ACCOUNT.membership.select, admin: { select: { name: true, isSystemAdmin: true, email: true } } } } },
  });
  const address = told && lasts(told) ? (told.unit?.email ?? told.membership?.admin.email) : null;
  if (address) await sendMessageNotice(address);
}

// ─── What an account does with its own ───────────────────

/**
 * Deletes every copy `me`'s account has of the conversation with `other`, in all its browsers.
 * The other side keeps its own. False when `other` does not exist for `me`.
 */
export async function deleteConversation(me: Asker, other: string): Promise<boolean> {
  if (!(await personOf(me, other))) return false;
  await prisma.$transaction(async (tx) => {
    await alone(tx);
    await tx.sealedEnvelope.deleteMany({ where: { browser: { accountId: me.account }, message: ofAccount(me, other) } });
    await sweep(tx);
  });
  return true;
}

/**
 * Whether `me` wants to be written to by `other`. Nothing it writes is kept for `me` from now
 * on, and it is not told. False when `other` does not exist for `me`.
 */
export async function setBlocked(me: Asker, other: string, blocked: boolean): Promise<boolean> {
  if (!(await personOf(me, other))) return false;
  return prisma.$transaction(async (tx) => {
    await together(tx);
    // An account that ended a moment ago blocks nobody: the row would keep both accounts for ever.
    if (!(await isThere(tx, me))) return false;
    if (blocked) await tx.messageBlock.createMany({ data: { blockerId: me.account, blockedId: other }, skipDuplicates: true });
    else await tx.messageBlock.deleteMany({ where: { blockerId: me.account, blockedId: other } });
    return true;
  });
}

export async function setEmail(me: Asker, on: boolean): Promise<void> {
  await prisma.messageAccount.updateMany({ where: { id: me.account }, data: { wantsEmail: on } });
}

/** Removes one browser of `me`'s account, or all of them, which turns messages off. False when there was none. */
export async function removeBrowser(me: Asker, which: string | "all"): Promise<boolean> {
  return prisma.$transaction((tx) => removeBrowsers(tx, { accountId: me.account, ...(which !== "all" && { id: which }) }));
}

/** Browsers go with every copy of a message they had. */
async function removeBrowsers(tx: Db, where: Prisma.MessageBrowserWhereInput): Promise<boolean> {
  await alone(tx);
  const { count } = await tx.messageBrowser.deleteMany({ where });
  await sweep(tx);
  return count > 0;
}

/**
 * Turns messages on in a browser: adds it to the account that is signed in. The account's
 * password is asked for, because a door code gives a session without one; the caller counts
 * the guesses. "password": it is wrong. "changed": the account ended, its password was changed
 * or its role taken away meanwhile. "crowded": it has as many browsers as it may, and
 * `replace` was not asked for, which removes the others.
 */
export async function addBrowser(session: Session, password: string, { key, secret, replace }: { key: Bytes; secret: string; replace: boolean }): Promise<{ account: string; browser: string } | "password" | "changed" | "crowded"> {
  const stored =
    session.type === "unit"
      ? await prisma.unit.findUnique({ where: { id: session.unitId }, select: { passwordHash: true } })
      : await prisma.admin.findUnique({ where: { id: session.adminId }, select: { passwordHash: true } });
  const passwordHash = stored?.passwordHash;
  if (!(await passwordMatches(password, passwordHash)) || !passwordHash) return "password";

  return prisma.$transaction(async (tx) => {
    const owner = await lockedOwner(tx, session, passwordHash);
    if (!owner) return "changed";
    await alone(tx);
    // A secret is one browser's, once. A page makes a new one each time.
    if ((await tx.messageBrowser.count({ where: { secretHash: hashOf(secret) } })) > 0) return "changed";

    const account = (await tx.messageAccount.findFirst({ where: owner, select: { id: true } })) ?? (await tx.messageAccount.create({ data: owner, select: { id: true } }));
    if (replace) {
      await tx.messageBrowser.deleteMany({ where: { accountId: account.id } });
    } else if ((await tx.messageBrowser.count({ where: { accountId: account.id } })) >= MESSAGE_LIMITS.browsers) {
      return "crowded";
    }
    const browser = await tx.messageBrowser.create({ data: { accountId: account.id, publicKey: key, secretHash: hashOf(secret), addedOn: newYorkDate() }, select: { id: true } });
    await sweep(tx);
    return { account: account.id, browser: browser.id };
  });
}

/**
 * Who the signed-in account is as an owner of messages, with its row locked until the
 * transaction ends: a rotation, a new password and a change of role all write to that row, so
 * each comes either wholly before a browser is added, and is seen here, or wholly after, and
 * removes it.
 */
async function lockedOwner(tx: Db, session: Session, passwordHash: string): Promise<{ buildingId: string; unitId: string; ownerSince: Date } | { buildingId: string; membershipId: string } | null> {
  if (session.type === "unit") {
    await tx.$queryRaw`SELECT 1 FROM "units" WHERE "id" = ${session.unitId} FOR UPDATE`;
    const unit = await tx.unit.findUnique({ where: { id: session.unitId }, select: { buildingId: true, isRegistered: true, qrTokenCreatedAt: true, passwordHash: true } });
    const same = unit?.isRegistered && unit.passwordHash === passwordHash && unit.qrTokenCreatedAt.getTime() === session.since.getTime();
    return same ? { buildingId: unit.buildingId, unitId: session.unitId, ownerSince: unit.qrTokenCreatedAt } : null;
  }
  const own = await ownMembership(session, tx);
  if (!own) return null;
  await tx.$queryRaw`SELECT 1 FROM "admins" WHERE "id" = ${session.adminId} FOR UPDATE`;
  await tx.$queryRaw`SELECT 1 FROM "admin_memberships" WHERE "id" = ${own.id} FOR UPDATE`;
  const admin = await tx.admin.findUnique({ where: { id: session.adminId }, select: { passwordHash: true } });
  const membership = await tx.adminMembership.findUnique({ where: { id: own.id }, select: MEMBERSHIP_ROLE });
  const same = membership && admin?.passwordHash === passwordHash && can({ type: "admin", ...resolveRole(membership) }, "messages");
  return same ? { buildingId: membership.buildingId, membershipId: own.id } : null;
}

// ─── Ends ────────────────────────────────────────────────

/** Whose browsers: a unit's, or those of an admin account in every building it has a role in. */
type Owner = { unitId: string } | { adminId: string };
const ownedBy = (owner: Owner): Prisma.MessageAccountWhereInput => ("unitId" in owner ? { unitId: owner.unitId } : { membership: { adminId: owner.adminId } });

/**
 * Removes the browsers of an account but those that hold one of the secrets in `keep`: what a
 * new password does, as it ends the account's other sessions. A reset keeps none.
 */
export async function removeOtherBrowsers(tx: Db, owner: Owner, keep: readonly string[] = []): Promise<void> {
  await removeBrowsers(tx, { account: ownedBy(owner), secretHash: { notIn: keep.map(hashOf) } });
}

/** Removes those browsers of an account that hold one of `secrets`: the one that signs out. */
export async function removeBrowsersWith(owner: Owner, secrets: readonly string[]): Promise<void> {
  await prisma.$transaction((tx) => removeBrowsers(tx, { account: ownedBy(owner), secretHash: { in: secrets.map(hashOf) } }));
}

/**
 * Ends the message accounts of a unit whose door code is replaced, or of memberships whose
 * role is taken away or no longer holds "messages": their browsers with every copy they had,
 * and the blocks by and against them. What they wrote to others stays with those until it is
 * too old. Part of the transaction that makes the change. The owner's row is locked first, as
 * addBrowser() locks it: a browser that is being added is either here already, or is refused.
 */
export async function endMessages(tx: Db, of: { unitId: string } | { memberships: string[] }): Promise<void> {
  if ("unitId" in of) await tx.$queryRaw`SELECT 1 FROM "units" WHERE "id" = ${of.unitId} FOR UPDATE`;
  else await tx.$queryRaw`SELECT 1 FROM "admin_memberships" WHERE "id" = ANY(${of.memberships}) ORDER BY "id" FOR UPDATE`;
  await alone(tx);
  const where = "unitId" in of ? { unitId: of.unitId } : { membershipId: { in: of.memberships } };
  const accounts = (await tx.messageAccount.findMany({ where, select: { id: true } })).map(({ id }) => id);
  await tx.messageBlock.deleteMany({ where: { OR: [{ blockerId: { in: accounts } }, { blockedId: { in: accounts } }] } });
  await removeBrowsers(tx, { accountId: { in: accounts } });
  await tx.messageAccount.deleteMany({ where: { id: { in: accounts }, ...UNUSED } });
}

/** No browser, and nobody has a message of it or to it. */
const UNUSED = { browsers: { none: {} }, written: { none: {} }, received: { none: {} } } satisfies Prisma.MessageAccountWhereInput;

/**
 * Deletes what nobody can read any more: messages that are too old or of which no browser has
 * an envelope, and accounts that have ended and that nobody has a message of. One that lasts
 * stays without a browser, and so does who blocked whom: turning messages off and on again is
 * no way around a block. Nor does it tell of one, as it would if only those that are blocked
 * found their old id again. Only inside alone().
 */
async function sweep(tx: Db): Promise<void> {
  await tx.sealedMessage.deleteMany({ where: { OR: [{ day: { lt: newYorkDate(MESSAGE_LIMITS.days) } }, { envelopes: { none: {} } }] } });
  await tx.messageAccount.updateMany({ where: { browsers: { none: {} } }, data: { wantsEmail: false, emailedOn: null } });
  const unused = await tx.messageAccount.findMany({ where: UNUSED, select: ACCOUNT });
  await tx.messageAccount.deleteMany({ where: { id: { in: unused.filter((account) => !lasts(account)).map(({ id }) => id) } } });
}

/** The same by itself: after a message was sent, and once a week. */
export const clearOldMessages = (): Promise<void> =>
  prisma.$transaction(async (tx) => {
    await alone(tx);
    await sweep(tx);
  });
