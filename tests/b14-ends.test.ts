import bcrypt from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DELETE as takeRole, PATCH as changeRoleRoute } from "@/app/api/admin/members/[id]/route";
import { PUT as changeDefinedRole } from "@/app/api/admin/system/roles/[id]/route";
import { POST as rotateRoute } from "@/app/api/admin/units/[id]/rotate/route";
import { POST as signOutRoute } from "@/app/api/auth/logout/route";
import { POST as messagesRoute } from "@/app/api/messages/route";
import { POST as registerRoute } from "@/app/api/register/route";
import { GET as readSettings, PATCH as saveSettings } from "@/app/api/settings/route";
import type { Prisma } from "@/generated/prisma/client";
import { sessionTokenHash } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { MESSAGES_API } from "@/lib/message-limits";
import type { Look } from "@/lib/messages";
import { createPasswordResetToken, resetPassword } from "@/lib/password-reset";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { acceptAuditEntries, auditEntries, refuseAuditEntries } from "./helpers/audit-log";
import { requestCookies } from "./helpers/cookies";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, giveRole } from "./helpers/factories";
import { PASSWORD, acceptAll, browserOfAdmin, browserOfUnit, countMessages, createHousehold, createRep, inTheMiddleOf, pageOfAdmin, pageOfUnit, reads, refusalOf, turnedOn, type TestBrowser } from "./helpers/messages";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// What ends an account of the messages, or one of its browsers: a door code that is replaced,
// a role that is taken away or changed, a new password, signing out. From the next request on
// nothing is read or written with what has ended, and whoever comes next finds nothing.

cheapPasswordHashing();

const NEW_PASSWORD = "another password altogether";
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

/** Unit 3A and unit 5B, who have written to each other, and the tenant rep, who has written with 3A. */
async function scene() {
  const building = await createBuilding();
  const [unitA, unitB] = [await createHousehold(building.id, { label: "3A" }), await createHousehold(building.id, { label: "5B" })];
  const repAccount = await createRep(building.id, { name: "Rosa" });
  const [a, b, rep] = [await browserOfUnit(unitA), await browserOfUnit(unitB), await browserOfAdmin(repAccount)];
  await a.send(b.account(), "From 3A");
  await b.look(a.account());
  await b.send(a.account(), "From 5B");
  await a.send(rep.account(), "To the rep");
  await rep.look(a.account());
  await rep.send(a.account(), "From the rep");
  // Known to each other by now, so that what follows is told as a change.
  await a.look(b.account());
  await b.look(a.account());
  await a.look(rep.account());
  return { building, unitA, unitB, repAccount, a, b, rep };
}

type Scene = Awaited<ReturnType<typeof scene>>;

/** Replaces the unit's door code, as the tenant rep does. */
async function rotate({ repAccount }: Pick<Scene, "repAccount">, unitId: string) {
  await signInAsAdmin(repAccount);
  return rotateRoute(apiRequest(`/api/admin/units/${unitId}/rotate`, { method: "POST" }), withId(unitId));
}

/** The next household scans the new door code and registers. */
async function moveIn(unitId: string) {
  const unit = await prisma.unit.findUniqueOrThrow({ where: { id: unitId } });
  await signInAsUnit(unit);
  const response = await registerRoute(apiRequest("/api/register", { body: { firstName: "Nia", email: `next-${unitId.slice(0, 8)}@example.test`, username: `next_${unitId.slice(0, 8)}`, password: PASSWORD } }));
  expect(response.status).toBe(200);
  return prisma.unit.findUniqueOrThrow({ where: { id: unitId } });
}

const listedAs = async (browser: TestBrowser, name: string) => (await browser.look()).people.filter((person) => person.name === name).map(({ account, open, earlier }) => ({ account, open, earlier }));

describe("a door code that is replaced", () => {
  it("ends the account: its browsers, every copy they had, and the blocks by and against it", async () => {
    const s = await scene();
    await s.a.block(s.b.account(), true);
    await s.b.block(s.a.account(), true);
    const former = s.a.account();

    expect((await rotate(s, s.unitA.id)).status).toBe(200);

    expect(await prisma.messageBrowser.count({ where: { accountId: former } })).toBe(0);
    expect(await countMessages()).toEqual({ accounts: 3, browsers: 2, messages: 4, envelopes: 4, blocks: 0 });
    expect(await refusalOf(s.a.look())).toBe("session");
    expect(await refusalOf(s.a.send(s.b.account(), "Still here"))).toBe("session");
  });

  it("leaves to the others what they were written, and lets nobody go on writing to the old account", async () => {
    const s = await scene();
    const former = s.a.account();
    await rotate(s, s.unitA.id);

    expect(await reads(s.b, former)).toEqual(["From 3A", "From 5B"]);
    expect(await reads(s.rep, former)).toEqual(["To the rep", "From the rep"]);
    expect(await refusalOf(s.b.send(former, "Are you there?"))).toBe("closed");
    expect(await listedAs(s.b, "3A")).toEqual([{ account: former, open: false, earlier: false }]);
  });

  it("gives the next household nothing of it, in a browser of its own or in the old one", async () => {
    const s = await scene();
    const former = s.a.account();
    await rotate(s, s.unitA.id);
    const next = await moveIn(s.unitA.id);

    // The phone the last household left behind still has its keys. They go with an account that has ended.
    const old = await pageOfUnit(next, { store: s.a.store });
    expect(await old.isOn()).toBe(false);
    expect(await old.raw({ action: "look", secret: s.a.kept()!.secret })).toMatchObject({ status: 403, body: { reason: "browser" } });

    const n = await browserOfUnit(next);
    expect(n.account()).not.toBe(former);
    expect((await n.look()).people.map(({ name, unread }) => [name, unread])).toEqual([["Rosa", 0], ["5B", 0]]);
    for (const other of [s.b, s.rep]) expect(await n.look(other.account())).toMatchObject({ conversation: { messages: [], held: 0, unreadable: 0 } });
    expect(await n.raw({ action: "look", with: former })).toMatchObject({ status: 404, body: { reason: "account" } });
    const { body } = await n.raw({ action: "look" });
    expect(JSON.stringify(body)).not.toContain(former);
  });

  it("is out of the next household's reach, and closed to the others, by the date alone: nothing has to be deleted for it", async () => {
    const s = await scene();
    await prisma.unit.update({ where: { id: s.unitA.id }, data: { qrTokenCreatedAt: new Date(Date.now() + 1000) } });

    const next = await pageOfUnit(s.unitA);
    expect(await next.raw({ action: "look", secret: s.a.kept()!.secret })).toMatchObject({ status: 403, body: { reason: "browser" } });
    expect(await listedAs(s.b, "3A")).toEqual([{ account: s.a.account(), open: false, earlier: false }]);
    expect(await refusalOf(s.b.send(s.a.account(), "Are you there?"))).toBe("closed");
  });

  it("shows the others the next household beside the former one, once it has turned messages on", async () => {
    const s = await scene();
    const former = s.a.account();
    await rotate(s, s.unitA.id);
    const next = await moveIn(s.unitA.id);
    expect(await listedAs(s.b, "3A")).toEqual([{ account: former, open: false, earlier: false }]);

    const n = await browserOfUnit(next);
    expect((await listedAs(s.b, "3A")).sort((x) => (x.open ? 1 : -1))).toEqual([
      { account: former, open: false, earlier: true },
      { account: n.account(), open: true, earlier: false },
    ]);
    // It is not taken for the one that was known under this name.
    expect((await s.b.look(n.account())).conversation!.news).toMatchObject({ another: true });
    expect(await refusalOf(s.b.send(n.account(), "Still you?"))).toBe("news");
    await acceptAll(s.b, n);
    await s.b.send(n.account(), "Welcome");
    expect(await reads(n, s.b)).toEqual(["Welcome"]);

    // The former one goes with its last message, and the list has one 3A again.
    await s.b.deleteConversation(former);
    expect(await listedAs(s.b, "3A")).toEqual([{ account: n.account(), open: true, earlier: false }]);
  });

  it("does not carry a block over to the next household", async () => {
    const s = await scene();
    await s.b.block(s.a.account(), true);
    await rotate(s, s.unitA.id);
    const n = await browserOfUnit(await moveIn(s.unitA.id));
    await n.send(s.b.account(), "Hello from the new neighbors");

    await acceptAll(s.b, n);
    expect(await reads(s.b, n)).toEqual(["Hello from the new neighbors"]);
  });

  it("says nothing in the admin log about messages", async () => {
    const s = await scene();
    await rotate(s, s.unitA.id);

    expect((await auditEntries()).map(({ kind, details }) => ({ kind, details }))).toEqual([{ kind: "unit_qr_rotated", details: { unit: { unit: "3A" } } }]);
  });

  it("ends nothing when the rotation cannot be recorded, and is not done", async () => {
    const s = await scene();
    const before = await countMessages();
    await refuseAuditEntries();
    await expect(rotate(s, s.unitA.id)).rejects.toThrow();
    await acceptAuditEntries();

    expect(await countMessages()).toEqual(before);
    expect(await reads(s.a, s.b)).toEqual(["From 3A", "From 5B"]);
  });
});

describe("a role", () => {
  const members = { take: async (by: Scene["repAccount"], id: string) => { await signInAsAdmin(by); return takeRole(apiRequest(`/api/admin/members/${id}`, { method: "DELETE" }), withId(id)); } };
  const membershipOf = async (adminId: string, buildingId: string) => (await prisma.adminMembership.findUniqueOrThrow({ where: { adminId_buildingId: { adminId, buildingId } } })).id;

  it("that is taken away between two requests is read and written with no more, and the server names nobody", async () => {
    const s = await scene();
    const other = await createAdmin("tenant_rep", s.building.id);
    const rep = s.rep.account();

    expect((await members.take(other, await membershipOf(s.repAccount.id, s.building.id))).status).toBe(200);

    expect(await refusalOf(s.rep.look())).toBe("session");
    expect(await prisma.messageBrowser.count({ where: { accountId: rep } })).toBe(0);
    expect(await refusalOf(s.a.send(rep, "Hello?"))).toBe("closed");
    const { body } = await s.a.raw({ action: "look" });
    expect((body.people as { account: string }[]).find(({ account }) => account === rep)).toMatchObject({ name: null, role: null, open: false });
    expect(JSON.stringify(body)).not.toContain("Rosa");
    // The tenant's own browser knows who it was, and still shows what was written.
    expect((await s.a.look()).people.find(({ account }) => account === rep)).toMatchObject({ name: "Rosa", role: "tenant_rep", open: false });
    expect(await reads(s.a, rep)).toEqual(["To the rep", "From the rep"]);
  });

  it("that is changed to one without messages ends it, for good", async () => {
    const s = await scene();
    const other = await createAdmin("tenant_rep", s.building.id);
    const id = await membershipOf(s.repAccount.id, s.building.id);
    const organizer = await createRole({ name: "Organizer", permissions: ["comment", "post"] });
    const change = async (role: string) => {
      await signInAsAdmin(other);
      return changeRoleRoute(apiRequest(`/api/admin/members/${id}`, { method: "PATCH", body: { role } }), withId(id));
    };

    expect((await change(organizer.id)).status).toBe(200);
    // Its session goes on, and for it there are no messages.
    expect((await s.rep.raw({ action: "look" })).status).toBe(404);
    expect(await refusalOf(s.rep.look())).toBe("session");
    expect(await refusalOf(s.a.send(s.rep.account(), "Hello?"))).toBe("closed");
    // The role it has now is nobody's business here, and neither is its name any more.
    const { people } = (await s.a.raw({ action: "look" })).body as Look;
    expect(people.find(({ household }) => !household)).toMatchObject({ name: null, role: null, open: false });

    // Given back, it starts anew: the keys of before are no good.
    expect((await change("tenant_rep")).status).toBe(200);
    expect(await s.rep.raw({ action: "look" })).toMatchObject({ status: 403, body: { reason: "browser" } });
  });

  it("that is changed to another with messages keeps them, and those who wrote with it are told", async () => {
    const s = await scene();
    const other = await createAdmin("tenant_rep", s.building.id);
    const id = await membershipOf(s.repAccount.id, s.building.id);
    const officer = await createRole({ name: "Officer", permissions: ["messages"] });
    await signInAsAdmin(other);
    expect((await changeRoleRoute(apiRequest(`/api/admin/members/${id}`, { method: "PATCH", body: { role: officer.id } }), withId(id))).status).toBe(200);

    expect(await reads(s.rep, s.a)).toEqual(["To the rep", "From the rep"]);
    const { conversation } = await s.a.look(s.rep.account());
    expect(conversation).toMatchObject({ person: { name: "Rosa", role: "Officer" }, news: { browsers: [], before: { name: "Rosa", role: "tenant_rep" } } });
    expect(await refusalOf(s.a.send(s.rep.account(), "Hello"))).toBe("news");
  });

  it("that a system admin takes messages out of ends them for everyone who holds it, in every building", async () => {
    const [here, there] = [await createBuilding(), await createBuilding()];
    const role = await createRole({ name: "Officer", permissions: ["comment", "messages"] });
    const passwordHash = await passwordHashFor(PASSWORD);
    const officers = [await createAdminWithRole(role, here.id, { passwordHash }), await createAdminWithRole(role, there.id, { passwordHash })];
    const browsers = [await browserOfAdmin(officers[0]), await browserOfAdmin(officers[1])];
    const system = await createAdmin("system_admin", null);
    const put = async (permissions: string[]) => {
      await signInAsAdmin(system);
      return changeDefinedRole(apiRequest(`/api/admin/system/roles/${role.id}`, { method: "PUT", body: { permissions } }), withId(role.id));
    };

    expect((await put(["comment"])).status).toBe(200);
    for (const browser of browsers) expect((await browser.raw({ action: "look" })).status).toBe(404);
    expect(await countMessages()).toMatchObject({ accounts: 0, browsers: 0 });

    expect((await put(["comment", "messages"])).status).toBe(200);
    for (const browser of browsers) expect(await browser.raw({ action: "look" })).toMatchObject({ status: 403 });
  });

  it("in one building gives nothing in another, whatever browser is used", async () => {
    const s = await scene();
    const second = await createBuilding();
    const there = await browserOfUnit(await createHousehold(second.id, { label: "1Z" }));
    const inSecond = await giveRole(s.repAccount, second.id, "tenant_rep");
    const rep = await browserOfAdmin(inSecond, { store: s.rep.store });

    // One browser, one account, two buildings: two sets of keys.
    expect(rep.tag).not.toBe(s.rep.tag);
    expect(rep.store.records.size).toBe(2);
    expect((await rep.look()).people.map(({ name }) => name)).toEqual(["1Z"]);
    expect(await rep.raw({ action: "look", secret: s.rep.kept()!.secret })).toMatchObject({ status: 403 });
    expect(await rep.raw({ action: "look", with: s.a.account() })).toMatchObject({ status: 404, body: { reason: "account" } });
    expect((await there.look()).people.map(({ name }) => name)).toEqual(["Rosa"]);
  });
});

describe("a new password", () => {
  const change = (secrets?: unknown) => saveSettings(apiRequest("/api/settings", { method: "PATCH", body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, ...(secrets !== undefined && { messageSecrets: secrets }) } }));

  it("removes every other browser of a unit, and keeps the one it was changed in", async () => {
    const s = await scene();
    const phone = await browserOfUnit(s.unitA);
    requestCookies.set(COOKIE_NAME, s.a.token);

    expect((await change([s.a.kept()!.secret])).status).toBe(200);

    expect(await reads(s.a, s.b)).toEqual(["From 3A", "From 5B"]);
    expect((await s.a.look()).browsers).toHaveLength(1);
    expect(await refusalOf(phone.look())).toBe("session");
    const again = await pageOfUnit(s.unitA, { store: phone.store });
    expect(await refusalOf(again.look())).toBe("browser");
    expect(await again.isOn()).toBe(false);
  });

  it.each([["nothing", undefined], ["what is not a list", "x"], ["what is no secret", ["x", 5, null, {}]], ["another account's secret", "other"]])("with %s removes them all, and is changed", async (_, given) => {
    const s = await scene();
    requestCookies.set(COOKIE_NAME, s.a.token);

    expect((await change(given === "other" ? [s.b.kept()!.secret] : given)).status).toBe(200);

    expect(await prisma.messageBrowser.count({ where: { account: { unitId: s.unitA.id } } })).toBe(0);
    expect(await reads(s.b, s.a.account())).toEqual(["From 3A", "From 5B"]);
    // The others can write to it again once it has turned messages on with the new password.
    const again = await pageOfUnit(s.unitA);
    expect(await refusalOf(again.turnOn(PASSWORD))).toBe("password");
    await again.turnOn(NEW_PASSWORD);
  });

  it("removes nothing when it is not changed, and neither does another change of the settings", async () => {
    const s = await scene();
    const before = await countMessages();
    requestCookies.set(COOKIE_NAME, s.a.token);

    expect((await saveSettings(apiRequest("/api/settings", { method: "PATCH", body: { currentPassword: "wrong", newPassword: NEW_PASSWORD } }))).status).toBe(401);
    expect((await saveSettings(apiRequest("/api/settings", { method: "PATCH", body: { firstName: "Ana" } }))).status).toBe(200);
    expect(await countMessages()).toEqual(before);
  });

  it("of an admin removes its other browsers in every building it has a role in", async () => {
    const s = await scene();
    const second = await createBuilding();
    const inSecond = await giveRole(s.repAccount, second.id, "tenant_rep");
    const here = await browserOfAdmin(inSecond, { store: s.rep.store });
    const elsewhere = [await browserOfAdmin(s.repAccount), await browserOfAdmin(inSecond)];
    requestCookies.set(COOKIE_NAME, s.rep.token);
    const { messageTags } = (await (await readSettings()).json()) as { messageTags: string[] };
    expect([...messageTags].sort()).toEqual([s.rep.tag, here.tag].sort());

    expect((await change(messageTags.map((tag) => s.rep.store.records.get(tag)!.secret))).status).toBe(200);

    expect(await refusalOf(s.rep.look())).toBeNull();
    // Changing the password ended the session in the other building, and not the keys.
    expect(await refusalOf((await pageOfAdmin(inSecond, { store: s.rep.store })).look())).toBeNull();
    expect(await prisma.messageBrowser.count({ where: { id: { in: elsewhere.map((browser) => browser.id()) } } })).toBe(0);
  });

  it("chosen where the admin is on the management side says nothing of messages, and removes its browsers elsewhere", async () => {
    const s = await scene();
    const second = await createBuilding();
    await signInAsAdmin(await giveRole(s.repAccount, second.id, "mgmt_rep"));

    expect(await (await readSettings()).json()).not.toHaveProperty("messageTags");
    expect((await change()).status).toBe(200);
    expect(await prisma.messageBrowser.count({ where: { id: s.rep.id() } })).toBe(0);
  });

  it("chosen with a reset link removes every browser", async () => {
    const s = await scene();
    expect(await resetPassword(await createPasswordResetToken({ unitId: s.unitA.id }), NEW_PASSWORD)).toBe("unit");
    expect(await resetPassword(await createPasswordResetToken({ adminId: s.repAccount.id }), NEW_PASSWORD)).toBe("admin");

    expect(await prisma.messageBrowser.findMany({ select: { id: true } })).toEqual([{ id: s.b.id() }]);
  });
});

describe("signing out", () => {
  const leave = (body?: unknown) => signOutRoute(apiRequest("/api/auth/logout", { method: "POST", body }));

  it("removes the browser that asks for it, and no other", async () => {
    const s = await scene();
    const phone = await browserOfUnit(s.unitA);
    requestCookies.set(COOKIE_NAME, s.a.token);

    expect((await leave({ messageSecrets: [s.a.kept()!.secret] })).status).toBe(200);

    expect(requestCookies.get(COOKIE_NAME)).toBeUndefined();
    expect(await prisma.session.count({ where: { tokenHash: sessionTokenHash(s.a.token) } })).toBe(0);
    expect(await prisma.messageBrowser.count({ where: { id: s.a.id() } })).toBe(0);
    expect(await refusalOf(phone.look())).toBeNull();
  });

  it.each([["nothing", undefined], ["an empty body", {}], ["what is no secret", { messageSecrets: "all" }], ["another account's secret", "other"]])("with %s removes none", async (_, body) => {
    const s = await scene();
    requestCookies.set(COOKIE_NAME, s.a.token);

    expect((await leave(body === "other" ? { messageSecrets: [s.b.kept()!.secret] } : body)).status).toBe(200);

    expect(await prisma.session.count({ where: { tokenHash: sessionTokenHash(s.a.token) } })).toBe(0);
    expect(await prisma.messageBrowser.count()).toBe(3);
    // The keys stay in the browser, for the next time this account signs in there.
    expect(await reads(await pageOfUnit(s.unitA, { store: s.a.store }), s.b)).toEqual(["From 3A", "From 5B"]);
  });

  it("goes on when the browser cannot be removed, and the log says no more than that", async () => {
    const s = await scene();
    requestCookies.set(COOKIE_NAME, s.a.token);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("the database is gone"));

    expect((await leave({ messageSecrets: [s.a.kept()!.secret] })).status).toBe(200);
    expect(await prisma.session.count({ where: { tokenHash: sessionTokenHash(s.a.token) } })).toBe(0);
    expect(said.mock.calls).toEqual([["[messages] Could not remove a browser that signed out"]]);
  });
});

describe("the pictures a browser keeps of pages it has left", () => {
  // Safari shows them while a finger swipes back or forward: a conversation too, after messages were
  // turned off. It drops those of the site for this header, and nothing else makes it.
  const dropped = (response: Response) => response.headers.get("clear-site-data");
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const SAFARI = `${IPHONE} Version/26.4 Mobile/15E148 Safari/604.1`;
  const signOut = (agent: string) => signOutRoute(apiRequest("/api/auth/logout", { method: "POST", headers: { "user-agent": agent } }));

  it.each([
    ["Safari on an iPhone", SAFARI],
    ["Chrome on an iPhone, which is Safari inside", `${IPHONE} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`],
    ["Firefox on an iPhone", `${IPHONE} FxiOS/146.0 Mobile/15E148 Safari/605.1.15`],
    ["Safari on a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15"],
  ])("are dropped when somebody signs out in %s", async (_, agent) => {
    const s = await scene();
    requestCookies.set(COOKIE_NAME, s.a.token);
    expect(dropped(await signOut(agent))).toBe('"cache"');
    // Nobody is signed in any more, and whoever asks again is answered alike.
    expect(dropped(await signOut(agent))).toBe('"cache"');
  });

  it.each([
    ["Chrome", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"],
    ["Chrome on Android", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36"],
    ["Edge", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"],
    ["Firefox", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0"],
    ["a browser that does not say what it is", ""],
  ])("are not spoken of to %s: it would empty its cache for nothing", async (_, agent) => {
    expect(dropped(await signOut(agent))).toBeNull();
  });

  it("are dropped with every answer that ends messages in this browser, and with no other", async () => {
    const s = await scene();
    const ask = async (browser: TestBrowser, body: object) => {
      requestCookies.set(COOKIE_NAME, browser.token);
      const response = await messagesRoute(apiRequest(MESSAGES_API, { headers: { "user-agent": SAFARI }, body: { tag: browser.tag, secret: browser.kept()!.secret, ...body } }) as Parameters<typeof messagesRoute>[0]);
      return [response.status, dropped(response)];
    };

    expect(await ask(s.a, { action: "look", with: s.b.account() })).toEqual([200, null]);
    expect(await ask(s.a, { action: "block", account: s.b.account(), on: true })).toEqual([200, null]);
    expect(await ask(s.a, { action: "delete", account: s.b.account() })).toEqual([200, null]);
    expect(await ask(s.a, { action: "delete", account: crypto.randomUUID() })).toEqual([404, null]);
    expect(await ask(s.a, { action: "nothing" })).toEqual([400, null]);

    // Turned off here; asked again; the tab of another account; nobody signed in.
    expect(await ask(s.a, { action: "remove", browser: s.a.id() })).toEqual([200, '"cache"']);
    expect(await ask(s.a, { action: "look" })).toEqual([403, '"cache"']);
    expect(await ask(s.b, { action: "look", tag: s.a.tag })).toEqual([409, '"cache"']);
    await prisma.session.deleteMany({ where: { tokenHash: sessionTokenHash(s.b.token) } });
    expect(await ask(s.b, { action: "look" })).toEqual([401, '"cache"']);
  });
});

describe("the keys an admin's browser is told to forget", () => {
  it("are those of every building it has a role in, one that holds messages no more included", async () => {
    const s = await scene();
    const second = await giveRole(s.repAccount, (await createBuilding()).id, "tenant_rep");
    const here = await browserOfAdmin(second, { store: s.rep.store });
    await prisma.adminMembership.updateMany({ where: { adminId: s.repAccount.id, buildingId: s.building.id }, data: { builtIn: "mgmt_rep" } });

    requestCookies.set(COOKIE_NAME, here.token);
    const { messageTags } = (await (await readSettings()).json()) as { messageTags: string[] };
    expect([...messageTags].sort()).toEqual([...s.rep.store.records.keys()].sort());
    expect(messageTags).toContain(s.rep.tag);
  });
});

describe("another account in the same browser", () => {
  it("does not find the keys of the first, and turns messages on for itself", async () => {
    const s = await scene();
    const unitC = await createHousehold(s.building.id, { label: "7C" });
    const page = await pageOfUnit(unitC, { store: s.a.store });

    expect(await page.isOn()).toBe(false);
    await turnedOn(page);
    expect(page.store.records.size).toBe(2);
    expect((await page.look()).people.every(({ unread }) => unread === 0)).toBe(true);
    expect(await reads(s.a, s.b)).toEqual(["From 3A", "From 5B"]);
  });

  it("signed in from another tab does not make the open page lose its keys, or use them for the wrong account", async () => {
    const s = await scene();
    const unitC = await createHousehold(s.building.id, { label: "7C" });
    const other = await browserOfUnit(unitC, { store: s.a.store });
    // The page of 3A is still open; its next request carries the session of 7C.
    const page = { ...s.a, raw: (body: object) => other.raw({ tag: s.a.tag, secret: s.a.kept()!.secret, ...body }) };

    for (const body of [{ action: "look" }, { action: "send", id: crypto.randomUUID(), to: s.b.account(), envelopes: [] }, { action: "remove", browser: "all" }]) {
      expect(await page.raw(body)).toEqual({ status: 409, body: { error: "Another account is signed in", reason: "session" } });
    }
    expect(s.a.kept()).toBeDefined();
    expect(await prisma.messageBrowser.count()).toBe(4);
  });
});

describe("a browser that is added while the account changes", () => {
  afterEach(acceptAuditEntries);

  /** Does `meanwhile` after the password was found to be right, and before the browser is stored. */
  const during = (meanwhile: () => Promise<unknown>) =>
    vi.mocked(bcrypt.compare).mockImplementationOnce((async () => {
      await meanwhile();
      return true;
    }) as typeof bcrypt.compare);

  it.each([
    ["the password", (s: Scene) => prisma.unit.update({ where: { id: s.unitA.id }, data: { passwordHash: "another" } })],
    ["the door code", async (s: Scene) => { const token = requestCookies.get(COOKIE_NAME)!.value; await rotate(s, s.unitA.id); requestCookies.set(COOKIE_NAME, token); }],
  ])("is refused: %s", async (_, meanwhile) => {
    const s = await scene();
    const page = await pageOfUnit(s.unitA);
    const { browsers } = await countMessages();
    during(() => meanwhile(s));

    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("changed");
    expect(await page.isOn()).toBe(false);
    expect((await countMessages()).browsers).toBeLessThanOrEqual(browsers);
    expect(await prisma.messageBrowser.count({ where: { account: { unitId: s.unitA.id }, id: { not: s.a.id() } } })).toBe(0);
  });

  it("waits for a rotation that has begun, and is refused with it", async () => {
    const unit = await createHousehold((await createBuilding()).id);
    const page = await pageOfUnit(unit);
    const rotated = (tx: Prisma.TransactionClient) => tx.unit.update({ where: { id: unit.id }, data: { qrTokenCreatedAt: new Date(Date.now() + 1000) } });

    expect(await inTheMiddleOf(rotated, () => refusalOf(page.turnOn(PASSWORD)))).toBe("changed");
    expect(await countMessages()).toMatchObject({ accounts: 0, browsers: 0 });
  });

  it.each([
    ["the role is taken away", (id: string) => prisma.adminMembership.delete({ where: { id } })],
    ["the role loses messages", (id: string) => prisma.adminMembership.update({ where: { id }, data: { builtIn: "mgmt_rep" } })],
    ["the password", async (id: string) => prisma.admin.updateMany({ where: { memberships: { some: { id } } }, data: { passwordHash: "another" } })],
  ])("is refused to an admin: %s", async (_, meanwhile) => {
    const building = await createBuilding();
    const admin = await createRep(building.id);
    const page = await pageOfAdmin(admin);
    const { id } = await prisma.adminMembership.findFirstOrThrow({ where: { adminId: admin.id } });
    during(() => meanwhile(id));

    expect(await refusalOf(page.turnOn(PASSWORD))).toBe("changed");
    expect(await countMessages()).toMatchObject({ accounts: 0, browsers: 0 });
  });
});

describe("an account that has ended and that nobody has a message of", () => {
  it("goes with the last message that somebody had of it", async () => {
    const s = await scene();
    const former = s.a.account();
    const isThere = async () => (await prisma.messageAccount.count({ where: { id: former } })) > 0;
    await rotate(s, s.unitA.id);

    await s.b.deleteConversation(former);
    expect(await isThere()).toBe(true);
    await s.rep.deleteConversation(former);
    expect(await isThere()).toBe(false);
  });

  it("leaves nothing behind at once, if there never was one", async () => {
    const building = await createBuilding();
    const [other, repAccount, unit] = [await createAdmin("tenant_rep", building.id), await createRep(building.id), await createHousehold(building.id, { label: "3A" })];
    const rep = await browserOfAdmin(repAccount);
    await (await browserOfUnit(unit)).block(rep.account(), true);
    const { id } = await prisma.adminMembership.findFirstOrThrow({ where: { adminId: repAccount.id } });

    await signInAsAdmin(other);
    expect((await takeRole(apiRequest(`/api/admin/members/${id}`, { method: "DELETE" }), withId(id))).status).toBe(200);
    expect(await countMessages()).toEqual({ accounts: 1, browsers: 1, messages: 0, envelopes: 0, blocks: 0 });
    expect((await rotate({ repAccount: other }, unit.id)).status).toBe(200);
    expect(await countMessages()).toEqual({ accounts: 0, browsers: 0, messages: 0, envelopes: 0, blocks: 0 });
  });
});

describe("what other changes leave alone", () => {
  it("a post, a comment and a role of somebody else change no row of the messages", async () => {
    const s = await scene();
    await acceptAll(s.a, s.b);
    const before = await everyRow();
    await createAdmin("tenant_rep", s.building.id);
    expect(rowsChanged(before, await everyRow()).map(({ table }) => table).filter((table) => /message|sealed/.test(table))).toEqual([]);
  });
});
