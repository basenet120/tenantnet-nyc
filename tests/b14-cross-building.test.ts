import { describe, expect, it } from "vitest";
import { POST } from "@/app/api/messages/route";
import DashboardPage from "@/app/dashboard/page";
import MessagesPage from "@/app/messages/page";
import { prisma } from "@/lib/db";
import { seal, padded, toBase64url } from "@/lib/message-crypto";
import { MESSAGES_API } from "@/lib/message-limits";
import { look, messageWhere } from "@/lib/messages";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { CALLERS, MARK, expectNothingOfOther, expectOutOfReach, fromOther, twoBuildings, type Attempt, type Caller } from "./helpers/cross-building";
import { PASSWORD, acceptAll, browserOfAdmin, browserOfUnit, createHousehold, newKey, type TestBrowser } from "./helpers/messages";
import { NOT_FOUND, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";

// Phase B14, asked about from another building (tests/helpers/cross-building.ts): two
// households write to each other there, and an account of this building asks for each of them,
// for their browsers and for their messages, with ids and even secrets it should not have.

cheapPasswordHashing();

/** The two buildings. In each, two households write to each other; at home the tenant rep takes part as well. */
async function twoBuildingsWithMessages() {
  const f = await twoBuildings();
  const passwordHash = await passwordHashFor(PASSWORD);
  await prisma.unit.update({ where: { id: f.home.unit.id }, data: { passwordHash } });
  const { adminId } = await prisma.adminMembership.findFirstOrThrow({ where: { buildingId: f.home.building.id, builtIn: "tenant_rep" } });
  await prisma.admin.update({ where: { id: adminId }, data: { passwordHash } });

  const unit = await browserOfUnit(f.home.unit);
  const neighbor = await browserOfUnit(await createHousehold(f.home.building.id, { label: "2B" }));
  const tenantRep = await browserOfAdmin({ id: adminId, buildingId: f.home.building.id });
  await unit.send(neighbor.account(), "Home hello");
  await unit.look(tenantRep.account());
  await tenantRep.look(neighbor.account());

  const theirs = await browserOfUnit(await createHousehold(f.other.building.id, { label: `${MARK} 2B` }));
  const theirNeighbor = await browserOfUnit(await createHousehold(f.other.building.id, { label: `${MARK} 3C` }));
  await theirs.send(theirNeighbor.account(), "Their hello");
  await acceptAll(theirNeighbor, theirs);
  await theirs.block(theirNeighbor.account(), true);
  const message = await prisma.sealedMessage.findFirstOrThrow({ where: { fromId: theirs.account() } });
  const rows = [...(await prisma.messageAccount.findMany({ where: { buildingId: f.other.building.id } })), ...(await prisma.messageBrowser.findMany({ where: { account: { buildingId: f.other.building.id } } })), message, ...(await prisma.sealedEnvelope.findMany({ where: { messageId: message.id } })), ...(await prisma.messageBlock.findMany())];
  f.other.ids.push(...rows.map(({ id }) => id));

  return { ...f, own: { unit, tenantRep } as Partial<Record<Caller, TestBrowser>>, neighbor, theirs, theirNeighbor, message };
}

type Fixture = Awaited<ReturnType<typeof twoBuildingsWithMessages>>;

/** The caller's own request, with `body` over it. Whoever takes no part has no secret of their own, and is given one. */
async function ask(f: Fixture, caller: Caller, body: (own: TestBrowser) => object | Promise<object>): Promise<Response> {
  const own = f.own[caller] ?? f.theirs;
  try {
    return await POST(apiRequest(MESSAGES_API, { body: { tag: own.tag, secret: own.kept()!.secret, ...(await body(own)) } }));
  } catch (error) {
    if ((error as { digest?: string }).digest !== NOT_FOUND.digest) throw error;
    return new Response("Not found", { status: 404 });
  }
}

/** A message that is locked as it should be, for the browsers `for` whoever they belong to. */
async function locked(from: TestBrowser, to: string, readers: TestBrowser[], id = crypto.randomUUID()) {
  const { keys } = from.kept()!;
  const envelopes = await Promise.all(
    readers.map(async (reader) => {
      const { enc, sealed } = await seal(crypto.subtle, { id, from: from.account(), to }, { id: from.id(), keys }, { id: reader.id(), key: toBase64url(reader.kept()!.keys.publicKey) }, padded("Hello over there", Date.now()));
      return { browser: reader.id(), enc: toBase64url(enc), sealed: toBase64url(sealed) };
    }),
  );
  return { action: "send", id, to, envelopes };
}

/** Units and the tenant rep take part, and are told what a made-up id is told. For the others there is no such address. */
const answered = (status: number) => ({ unit: status, tenantRep: status, mgmtRep: 404, systemAdmin: 404 });

const ATTEMPTS: { attempt: string; body: (f: Fixture, own: TestBrowser) => object | Promise<object>; status: Attempt["status"] }[] = [
  { attempt: "looking at the conversation with a household there", body: (f) => ({ action: "look", with: f.theirs.account() }), status: answered(404) },
  { attempt: "looking at it, with the id of a message there", body: (f) => ({ action: "look", with: f.theirs.account(), want: [f.message.id] }), status: answered(404) },
  { attempt: "writing to a household there, locked for exactly its browsers and the own ones", body: async (f, own) => locked(own, f.theirs.account(), [own, f.theirs]), status: answered(404) },
  { attempt: "writing to a neighbor, with an envelope for a browser there", body: async (f, own) => locked(own, f.neighbor.account(), [own, f.neighbor, f.theirs]), status: answered(409) },
  { attempt: "writing to a neighbor, with a browser there in the place of the neighbor's", body: async (f, own) => locked(own, f.neighbor.account(), [own, f.theirs]), status: answered(409) },
  { attempt: "writing to a neighbor under the id of a message there", body: async (f, own) => locked(own, f.neighbor.account(), [own, f.neighbor], f.message.id), status: answered(409) },
  { attempt: "deleting a conversation with a household there", body: (f) => ({ action: "delete", account: f.theirs.account() }), status: answered(404) },
  { attempt: "removing a browser there", body: (f) => ({ action: "remove", browser: f.theirs.id() }), status: answered(404) },
  { attempt: "a browser's secret from there", body: (f) => ({ action: "look", secret: f.theirs.kept()!.secret }), status: answered(403) },
  { attempt: "removing every browser with a secret from there", body: (f) => ({ action: "remove", browser: "all", secret: f.theirs.kept()!.secret }), status: answered(403) },
  { attempt: "adding a browser with a secret from there", body: async (f) => ({ action: "add", password: PASSWORD, key: (await newKey()).key, secret: f.theirs.kept()!.secret, replace: true }), status: answered(409) },
  { attempt: "the page of an account there", body: (f) => ({ action: "look", tag: f.theirs.tag, secret: f.theirs.kept()!.secret }), status: answered(409) },
  { attempt: "a building named in the request", body: (f) => ({ action: "look", with: f.theirs.account(), buildingId: f.other.building.id, building_id: f.other.building.id }), status: answered(404) },
];

describe.each(CALLERS)("the messages of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("are out of reach of $attempt", async ({ attempt, body, status }) => {
    const f = await twoBuildingsWithMessages();
    await expectOutOfReach(f, caller, { attempt, request: () => ask(f, caller, (own) => body(f, own)), status });
    // They are where they were, for those they are for.
    expect((await f.theirNeighbor.look(f.theirs.account())).conversation!.messages.map(({ text }) => text)).toEqual(["Their hello"]);
  });

  it("are neither read nor shown by the page and the way there", async () => {
    const f = await twoBuildingsWithMessages();
    await f.signInAs[caller]();

    if (f.own[caller]) await expectNothingOfOther(f, () => MessagesPage());
    else await expect(MessagesPage()).rejects.toMatchObject(NOT_FOUND);
    await expectNothingOfOther(f, () => DashboardPage());
  });
});

describe("the messages of a building", () => {
  it("are asked for with the building: the rule finds none of an account's in another one", async () => {
    const f = await twoBuildingsWithMessages();
    const me = await f.own.unit!.asker();
    const found = (building: string) => prisma.sealedMessage.count({ where: messageWhere({ ...me, buildingId: building }) });

    expect([await found(f.home.building.id), await found(f.other.building.id)]).toEqual([1, 0]);
  });

  it("are blocked by its own households alone", async () => {
    const f = await twoBuildingsWithMessages();
    await expectOutOfReach(f, "unit", { attempt: "", request: () => ask(f, "unit", () => ({ action: "block", account: f.theirs.account(), on: true })), status: answered(404) });
  });

  it.each(["unit", "tenantRep"] as const)("are all that a %s of it is listed: not one row of the other is read", async (caller) => {
    const f = await twoBuildingsWithMessages();
    const own = f.own[caller]!;
    const me = await own.asker();

    const read = await rowsReadBy(() => look(me, f.neighbor.account(), [f.message.id]));
    expect(fromOther(read, f)).toEqual([]);
    expect(read).toContain(f.neighbor.account());
    const { people } = await own.look();
    expect(people.map(({ name }) => name).sort()).toEqual(caller === "unit" ? ["", "2B"] : ["1A", "2B"]);
  });
});
