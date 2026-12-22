import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as publishMinutes, PUT as saveMinutes } from "@/app/api/admin/governance/meetings/[id]/minutes/route";
import { DELETE as removeMeeting, PUT as changeMeeting } from "@/app/api/admin/governance/meetings/[id]/route";
import { POST as callMeeting } from "@/app/api/admin/governance/meetings/route";
import { POST as closeRoute } from "@/app/api/admin/governance/motions/[id]/close/route";
import { POST as writeDraft } from "@/app/api/admin/governance/motions/route";
import { PATCH as changeMember, DELETE as removeMember } from "@/app/api/admin/members/[id]/route";
import { GET as listMembers, POST as addMember } from "@/app/api/admin/members/route";
import { PUT as setModeRoute } from "@/app/api/admin/system/buildings/[id]/mode/route";
import { POST as defineRole } from "@/app/api/admin/system/roles/route";
import AuditLogPage from "@/app/audit-log/page";
import FinancesPage from "@/app/governance/finances/page";
import MeetingPage from "@/app/governance/meetings/[id]/page";
import MotionPage from "@/app/governance/motions/[id]/page";
import OfficesPage from "@/app/governance/offices/page";
import GovernancePage from "@/app/governance/page";
import WeightsPage from "@/app/governance/weights/page";
import { readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { committeeWhere, figureWhere, meetingWhere, motionWhere, officeWhere, weighedUnitWhere } from "@/lib/governance";
import { PERMISSIONS, permissionsFor, type AdminViewer, type Permission } from "@/lib/permissions";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit } from "./helpers/factories";
import { castDirectly, createCommittee, createDraft, createFigure, createMeeting, createOffice, createOpenMotion, createWeight, setMode } from "./helpers/governance";
import { NOT_FOUND, elementsNamed, pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

vi.mock("@/lib/email", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(actual).map(([name, value]) => [name, name.startsWith("send") ? vi.fn(async () => 1) : value]));
});

// A co-op's or condo's board: closed sessions, which only its members are told of; what
// management reads and does not; who can make somebody a member. Weights and figures are in
// b9-weights.test.ts and b9-figures.test.ts.

const SECRET = "Zephyr";
const ALL = Object.keys(PERMISSIONS) as Permission[];
const ALL_BUT_BOARD = permissionsFor("tenant").filter((permission) => permission !== "board");
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const MEETING = { title: "Assembly", startsAt: "2027-01-12T19:00" };

async function scene() {
  const building = await createBuilding({ name: "Home House" });
  await setMode(building.id, "coop");
  const unit = await createUnit(building.id, { label: "1A" });
  const neighbour = await createUnit(building.id, { label: "1B" });
  await createWeight(unit, { shares: 251 });
  await createWeight(neighbour, { shares: 149 });
  const voters = [
    { unit, weight: "251" },
    { unit: neighbour, weight: "149" },
  ];
  const open = await createMeeting(building, { title: "Annual meeting", agenda: "Roof", minutes: ["We met."], minutesDraft: "Half a correction" });
  const closed = await createMeeting(building, { title: `${SECRET} session`, place: `${SECRET} room`, agenda: `${SECRET} agenda`, closed: true, minutes: [`${SECRET} minutes`], minutesDraft: `${SECRET} draft` });
  const upcoming = await createMeeting(building, { title: `${SECRET} next session`, closed: true });
  const result = await createOpenMotion(building, voters, { title: "Repair the roof", meetingId: open.id });
  await castDirectly(result.id, unit, "yes");
  await castDirectly(result.id, neighbour, "no");
  const voting = await createOpenMotion(building, voters, { title: "Buy a boiler", meetingId: open.id });
  const alone = await createOpenMotion(building, voters, { title: "Change the bylaws" });
  const draft = await createDraft(building, { title: "Raise the fees", meetingId: open.id });
  await createOffice(unit, "president");
  await createCommittee(building, "Safety", [neighbour]);
  await createFigure(building, { name: "Laundry income" });
  const boardRole = await createRole({ name: "Board Member", permissions: ["board"] });
  const member = await createAdminWithRole(boardRole, building.id);
  const officer = await createAdminWithRole(await createRole({ name: "All But Board", permissions: ALL_BUT_BOARD }), building.id);
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);

  // Two motions are closed as they are in use, by the route.
  await signInAsAdmin(tenantRep);
  for (const motion of [result, alone]) expect((await closeRoute(request("POST"), withId(motion.id))).status).toBe(200);
  await prisma.$executeRawUnsafe(`TRUNCATE audit_log`);
  return { building, unit, neighbour, open, closed, upcoming, result, voting, alone, draft, boardRole, member, officer, tenantRep, mgmtRep, systemAdmin };
}

type Scene = Awaited<ReturnType<typeof scene>>;

const viewer = (s: Scene, side: unknown, permissions: unknown) => ({ type: "admin", side, permissions, buildingId: s.building.id }) as AdminViewer;
const unitViewer = (unit: { id: string; buildingId: string; qrTokenCreatedAt: Date }) => ({ type: "unit" as const, unitId: unit.id, buildingId: unit.buildingId, since: unit.qrTokenCreatedAt });

async function shown(v: Parameters<typeof meetingWhere>[0]) {
  const titles = (rows: { title: string }[]) => rows.map((row) => row.title).sort();
  return {
    meetings: titles(await prisma.meeting.findMany({ where: meetingWhere(v), select: { title: true } })),
    motions: titles(await prisma.motion.findMany({ where: motionWhere(v), select: { title: true } })),
    offices: await prisma.officeHolder.count({ where: officeWhere(v) }),
    committees: await prisma.committee.count({ where: committeeWhere(v) }),
    figures: await prisma.financialFigure.count({ where: figureWhere(v) }),
    weights: await prisma.unit.count({ where: weighedUnitWhere(v) }),
  };
}

const OPENED = ["Buy a boiler", "Change the bylaws", "Repair the roof"];
const THE_UNITS = { meetings: ["Annual meeting"], motions: OPENED, offices: 1, committees: 1, figures: 1, weights: 0 };
const CLOSED = [`${SECRET} next session`, `${SECRET} session`];
const MANAGEMENT = { meetings: ["Annual meeting"], motions: ["Repair the roof"], offices: 0, committees: 0, figures: 0, weights: 0 };
const NOTHING = { meetings: [], motions: [], offices: 0, committees: 0, figures: 0, weights: 0 };

describe("the rule, where a board governs", () => {
  it("shows a closed session to whoever holds `board`, and to nobody else: no tenant rep, no system admin", async () => {
    const s = await scene();
    expect(await shown(viewer(s, "tenant", ["board"]))).toEqual({ ...THE_UNITS, meetings: ["Annual meeting", ...CLOSED], weights: 2 });
    expect(await shown(unitViewer(s.unit))).toEqual(THE_UNITS);
    expect(await shown(viewer(s, "tenant", []))).toEqual(THE_UNITS);
    const keeper = { ...THE_UNITS, motions: [...OPENED, "Raise the fees"].sort() };
    expect(await shown(viewer(s, "tenant", ALL_BUT_BOARD))).toEqual(keeper);
    expect(await shown(adminViewer("tenant_rep", s.building.id))).toEqual(keeper);
    expect(await shown(adminViewer("system_admin", s.building.id))).toEqual(keeper);
  });

  it("shows the management side open meetings and the results of motions voted at them, whatever it carries", async () => {
    const s = await scene();
    for (const permissions of [[], ["comment"], ["board"], ALL]) expect(await shown(viewer(s, "management", permissions))).toEqual(MANAGEMENT);
    expect(await shown(viewer(s, "board", ALL))).toEqual(MANAGEMENT);
    expect(await shown(viewer(s, undefined, ALL))).toEqual(MANAGEMENT);
  });

  it("shows nothing of it once the building has no mode, to board members and management as well", async () => {
    const s = await scene();
    await setMode(s.building.id, "none");
    for (const v of [viewer(s, "tenant", ALL), viewer(s, "management", ["comment"]), unitViewer(s.unit)]) expect(await shown(v)).toEqual(NOTHING);
  });

  it("never opens what an association wrote to management, nor a closed session to an association", async () => {
    const s = await scene();
    // What the routes refuse: the building's mode set over rows of the other kind.
    await setMode(s.building.id, "association");
    await createMeeting(s.building, { title: "Tenants only" });
    expect((await shown(viewer(s, "tenant", ALL))).meetings).toEqual(["Annual meeting", "Tenants only"]);
    expect(await shown(viewer(s, "management", ALL))).toEqual(NOTHING);
    await setMode(s.building.id, "condo");
    expect((await shown(viewer(s, "management", ALL))).meetings).toEqual(["Annual meeting"]);
  });
});

const EVERYONE_ELSE = {
  "a unit": (s: Scene) => signInAsUnit(s.unit),
  "the tenant rep": (s: Scene) => signInAsAdmin(s.tenantRep),
  "an officer who holds everything but `board`": (s: Scene) => signInAsAdmin(s.officer),
  "a system admin": (s: Scene) => signInAsAdmin(s.systemAdmin, s.building.id),
  "the management rep": (s: Scene) => signInAsAdmin(s.mgmtRep),
};

describe("a closed session leaves no sign", () => {
  /** Every page of the feature and the admin log, as the signed-in caller is given them. */
  async function pages(s: Scene) {
    const load: Record<string, () => Promise<unknown>> = {
      home: () => GovernancePage(),
      offices: () => OfficesPage(),
      finances: () => FinancesPage(),
      weights: () => WeightsPage(),
      meeting: () => MeetingPage(withId(s.open.id)),
      result: () => MotionPage(withId(s.result.id)),
      voting: () => MotionPage(withId(s.voting.id)),
      draft: () => MotionPage(withId(s.draft.id)),
      closed: () => MeetingPage(withId(s.closed.id)),
      upcoming: () => MeetingPage(withId(s.upcoming.id)),
      log: () => AuditLogPage({ searchParams: Promise.resolve({}) }),
    };
    const seen: Record<string, string> = {};
    for (const [name, page] of Object.entries(load)) seen[name] = await page().then(pageText, (error: { digest?: string }) => `${error.digest}`);
    return seen;
  }

  it.each(Object.entries(EVERYONE_ELSE))("for %s: every page is the same with closed sessions and without", async (_, signIn) => {
    const s = await scene();
    // Something of each kind in the log, before and after the entries of a session.
    const entry = (kind: string) => ({ buildingId: s.building.id, kind, actorRole: "Board Member", actorId: s.member.id, details: { date: "2027-01-12" } });
    await prisma.auditLogEntry.create({ data: entry("meeting_called") });
    const quiet = async () => {
      await signIn(s);
      return pages(s);
    };
    const withSessions = await quiet();

    await signInAsAdmin(s.member);
    const called = await callMeeting(request("POST", { ...MEETING, title: `${SECRET} third`, closed: true }));
    const { id } = (await called.json()) as { id: string };
    expect((await saveMinutes(request("PUT", { body: `${SECRET} notes` }), withId(id))).status).toBe(200);
    expect((await publishMinutes(request("POST", { body: `${SECRET} notes`, correction: false }), withId(id))).status).toBe(201);
    expect(await prisma.auditLogEntry.count({ where: { kind: { startsWith: "closed_session_" } } })).toBe(2);

    const after = await quiet();
    expect(after).toEqual(withSessions);
    expect(JSON.stringify(after)).not.toMatch(new RegExp(`${SECRET}|closed_session|Closed session`, "i"));
    expect(after.closed).toBe(NOT_FOUND.digest);
    expect(after.upcoming).toBe(NOT_FOUND.digest);
  });

  it.each(["tenantRep", "officer", "systemAdmin", "mgmtRep"] as const)("for %s: a route answers about one as about a meeting that is not there", async (who) => {
    const s = await scene();
    await signInAsAdmin(s[who], s.building.id);
    const asks: ((id: string) => Promise<Response>)[] = [
      (id) => changeMeeting(request("PUT", MEETING), withId(id)),
      (id) => removeMeeting(request("DELETE"), withId(id)),
      (id) => saveMinutes(request("PUT", { body: "Mine" }), withId(id)),
      (id) => publishMinutes(request("POST", { body: "Mine", correction: false }), withId(id)),
      (id) => writeDraft(request("POST", { title: "Mine", anonymous: false, meetingId: id })),
    ];
    const before = await everyRow();
    for (const ask of asks) {
      const [there, nowhere] = [await ask(s.upcoming.id), await ask("nothing")];
      expect(`${there.status} ${await there.text()}`).toBe(`${nowhere.status} ${await nowhere.text()}`);
      expect(there.status).toBe(who === "mgmtRep" ? 403 : 404);
    }
    expect((await callMeeting(request("POST", { ...MEETING, closed: true }))).status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("does not keep a system admin from turning a board into an association: a refusal would tell of it", async () => {
    const building = await createBuilding();
    await setMode(building.id, "coop");
    await createMeeting(building, { closed: true });
    await signInAsAdmin(await createAdmin("system_admin", null));
    expect((await setModeRoute(request("PUT", { mode: "association" }), withId(building.id))).status).toBe(200);
    expect(await prisma.meeting.count({ where: meetingWhere(adminViewer("system_admin", building.id)) })).toBe(0);
  });

  it("reads page after page of the log without a gap", async () => {
    const s = await scene();
    const at = (n: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, n));
    await prisma.auditLogEntry.createMany({
      data: Array.from({ length: 120 }, (_, n) => ({ buildingId: s.building.id, kind: n % 2 ? "meeting_called" : "closed_session_called", actorRole: "Board Member", actorId: s.member.id, createdAt: at(n), details: {} })),
    });
    await signInAsUnit(s.unit);
    const session = (await getSession())!;
    const [first, second] = [await readAuditLog(session, 1), await readAuditLog(session, 2)];
    expect([first?.lines.length, first?.hasMore, second?.lines.length, second?.hasMore]).toEqual([50, true, 10, false]);
    await signInAsAdmin(s.member);
    expect((await readAuditLog((await getSession())!, 1))?.lines.filter((line) => line.kind === "closed_session_called")).toHaveLength(25);
  });
});

describe("a board member", () => {
  it("calls, changes, minutes and calls off closed sessions, each under a kind of its own", async () => {
    const s = await scene();
    await signInAsAdmin(s.member);
    const { id } = (await (await callMeeting(request("POST", { ...MEETING, closed: true }))).json()) as { id: string };
    expect((await changeMeeting(request("PUT", { ...MEETING, startsAt: "2027-01-19T19:00" }), withId(id))).status).toBe(200);
    expect((await publishMinutes(request("POST", { body: "We met.", correction: false }), withId(id))).status).toBe(201);
    expect((await publishMinutes(request("POST", { body: "We met late.", correction: true }), withId(id))).status).toBe(201);
    expect((await removeMeeting(request("DELETE"), withId(s.upcoming.id))).status).toBe(200);
    const entry = (kind: string, subjectId: string, date: string) => auditEntry({ buildingId: s.building.id, actorRole: "Board Member", actorId: s.member.id, kind, subjectId, details: { date } });
    expect(await auditEntries()).toEqual([
      entry("closed_session_called", id, "2027-01-12"),
      entry("closed_session_changed", id, "2027-01-19"),
      entry("closed_session_minutes_published", id, "2027-01-19"),
      entry("closed_session_minutes_corrected", id, "2027-01-19"),
      entry("closed_session_removed", s.upcoming.id, "2027-01-11"),
    ]);
  });

  it("reads one with the notice of what the site cannot promise, and no way to add a motion", async () => {
    const s = await scene();
    await signInAsAdmin(s.member);
    const page = await MeetingPage(withId(s.closed.id));
    expect(pageText(page)).toContain("Whoever runs the platform's database could still read it");
    expect(pageText(page)).toContain(`${SECRET} minutes`);
    expect(elementsNamed(page, "MinutesForm")).toEqual([expect.objectContaining({ audience: "closed" })]);
    expect(elementsNamed(page, "MotionForm")).toEqual([]);
    expect(elementsNamed(await GovernancePage(), "MeetingForm")).toEqual([expect.objectContaining({ audience: "closed" })]);
  });

  it("who also writes motions is told that the session does not exist when attaching one", async () => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ permissions: ["board", "association"] }), s.building.id));
    const answer = await writeDraft(request("POST", { title: "Mine", anonymous: false, meetingId: s.upcoming.id }));
    expect([answer.status, await answer.text()]).toEqual([404, '{"error":"Meeting not found"}']);
    // Nor is it offered.
    for (const form of elementsNamed(await GovernancePage(), "MotionForm")) expect(JSON.stringify(form)).not.toContain(SECRET);
  });

  it("who does not hold `association` keeps no open meeting", async () => {
    const s = await scene();
    await signInAsAdmin(s.member);
    const before = await everyRow();
    expect((await callMeeting(request("POST", MEETING))).status).toBe(403);
    expect((await changeMeeting(request("PUT", MEETING), withId(s.open.id))).status).toBe(403);
    expect((await removeMeeting(request("DELETE"), withId(s.open.id))).status).toBe(403);
    expect((await saveMinutes(request("PUT", { body: "Mine" }), withId(s.open.id))).status).toBe(403);
    expect((await publishMinutes(request("POST", { body: "Mine", correction: true }), withId(s.open.id))).status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(elementsNamed(await MeetingPage(withId(s.open.id)), "MinutesForm")).toEqual([]);
  });

  it("has no closed sessions in an association", async () => {
    const s = await scene();
    const other = await createBuilding();
    await setMode(other.id, "association");
    await signInAsAdmin(await createAdminWithRole(s.boardRole, other.id));
    const before = await everyRow();
    expect((await callMeeting(request("POST", { ...MEETING, closed: true }))).status).toBe(404);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    await expect(createMeeting(other, { closed: true })).rejects.toThrow(/meetings_closed_is_a_boards/);
  });
});

describe("the database", () => {
  it("never makes a closed session an open one, nor an open one closed", async () => {
    const s = await scene();
    for (const [meeting, closed] of [[s.upcoming, false], [s.closed, false], [s.open, true], [await createMeeting(s.building), true]] as const) {
      await expect(prisma.meeting.update({ where: { id: meeting.id }, data: { closed } })).rejects.toThrow(/open or closed as it was called/);
    }
  });

  it("lets no motion belong to a closed session", async () => {
    const s = await scene();
    await expect(createDraft(s.building, { meetingId: s.upcoming.id })).rejects.toThrow(/cannot belong to a closed session/);
    await expect(prisma.motion.update({ where: { id: s.draft.id }, data: { meetingId: s.upcoming.id } })).rejects.toThrow(/cannot belong to a closed session/);
  });
});

it.each([["yes"], [1], [null]])("a request whose `closed` is %s is refused, not taken for an open meeting", async (closed) => {
  const s = await scene();
  await signInAsAdmin(await createAdminWithRole(await createRole({ permissions: ["board", "association"] }), s.building.id));
  expect((await callMeeting(request("POST", { ...MEETING, closed }))).status).toBe(400);
});

describe("property management, where a board governs", () => {
  it("reads the open meeting and its result as a number of units, and nothing about who may vote or how", async () => {
    const s = await scene();
    await signInAsAdmin(s.mgmtRep);

    const home = await GovernancePage();
    expect(pageText(home)).toContain("What the building's board shares with property management");
    for (const hidden of ["Buy a boiler", "Change the bylaws", "Raise the fees", "/governance/offices", "/governance/finances", "/governance/weights", "Voting rules"]) expect(pageText(home)).not.toContain(hidden);
    for (const form of ["MeetingForm", "MotionForm", "RulesForm"]) expect(elementsNamed(home, form)).toEqual([]);

    const meeting = pageText(await MeetingPage(withId(s.open.id)));
    expect(meeting).toContain("We met.");
    expect(meeting).toContain("Repair the roof");
    for (const hidden of ["Half a correction", "Buy a boiler", "Raise the fees"]) expect(meeting).not.toContain(hidden);

    // Without the ids and the exact times, in which any three digits can turn up.
    const result = pageText(await MotionPage(withId(s.result.id))).replace(/[0-9a-f-]{36}|\S+T[\d:.]+Z/g, "");
    expect(result).toContain("The motion passed.");
    expect(result).toContain("The totals count units.");
    for (const hidden of ["1A", "1B", "251", "149", "400", "shares", "Units that have voted"]) expect(result).not.toContain(hidden);

    for (const page of [() => MotionPage(withId(s.voting.id)), () => MotionPage(withId(s.alone.id)), () => MotionPage(withId(s.draft.id)), OfficesPage, FinancesPage, WeightsPage]) {
      await expect(page()).rejects.toMatchObject(NOT_FOUND);
    }
  });

  it("a unit reads the same result with the shares and how each unit voted", async () => {
    const s = await scene();
    await signInAsUnit(s.neighbour);
    const result = pageText(await MotionPage(withId(s.result.id)));
    for (const told of ["251 shares", "149 shares", "400 shares", "1A", "1B"]) expect(result).toContain(told);
  });
});

describe("who makes somebody a board member", () => {
  const roles = async () => ((await (await listMembers()).json()) as { roles: { ref: string }[] }).roles.map((role) => role.ref);
  const membership = (admin: { id: string }) => prisma.adminMembership.findFirstOrThrow({ where: { adminId: admin.id } });

  it.each(["tenantRep", "officer", "chair"] as const)("not %s, whatever else they hold: neither giving, changing nor taking away", async (who) => {
    const s = await scene();
    // Holds everything a building has, `board` included.
    const chair = await createAdminWithRole(await createRole({ name: "Chair" }), s.building.id);
    await signInAsAdmin(who === "chair" ? chair : s[who]);
    const before = await everyRow();
    expect(await roles()).not.toContain(s.boardRole.id);
    expect((await addMember(request("POST", { email: "friend@example.test", role: s.boardRole.id }))).status).toBe(403);
    expect((await changeMember(request("PATCH", { role: "mgmt_rep" }), withId((await membership(s.member)).id))).status).toBe(403);
    expect((await changeMember(request("PATCH", { role: s.boardRole.id }), withId((await membership(s.mgmtRep)).id))).status).toBe(403);
    expect((await removeMember(request("DELETE"), withId((await membership(s.member)).id))).status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("a system admin does, without holding it, and each time it is in the building's log", async () => {
    const s = await scene();
    await signInAsAdmin(s.systemAdmin, s.building.id);
    expect(await roles()).toContain(s.boardRole.id);
    expect((await addMember(request("POST", { email: "friend@example.test", role: s.boardRole.id }))).status).toBe(200);
    expect((await changeMember(request("PATCH", { role: s.boardRole.id }), withId((await membership(s.officer)).id))).status).toBe(200);
    // The last member can go: a board left with nobody keeps its closed sessions unread.
    for (const { id } of await prisma.adminMembership.findMany({ where: { roleId: s.boardRole.id } })) expect((await removeMember(request("DELETE"), withId(id))).status).toBe(200);
    expect((await auditEntries()).map((entry) => entry.kind)).toEqual(["role_granted", "role_changed", "role_removed", "role_removed", "role_removed"]);
    await expect(MeetingPage(withId(s.closed.id))).rejects.toMatchObject(NOT_FOUND);
  });

  it("no role on the management side can hold it: not by the route, nor in the database", async () => {
    const s = await scene();
    await signInAsAdmin(s.systemAdmin);
    expect((await defineRole(request("POST", { name: "Managing Agent", side: "management", permissions: ["comment", "board"] }))).status).toBe(400);
    await expect(createRole({ side: "management", permissions: ["board"] })).rejects.toThrow(/roles_management_side/);
    expect((await defineRole(request("POST", { name: "Board Treasurer", side: "tenant", permissions: ["board"] }))).status).toBe(201);
  });
});

describe("when the entry in the admin log cannot be written", () => {
  beforeEach(refuseAuditEntries);
  afterEach(acceptAuditEntries);

  it("nothing is done to a closed session", async () => {
    const building = await createBuilding();
    await setMode(building.id, "coop");
    const session = await createMeeting(building, { closed: true });
    await signInAsAdmin(await createAdminWithRole(await createRole({ permissions: ["board"] }), building.id));
    const before = await everyRow();
    for (const act of [
      () => callMeeting(request("POST", { ...MEETING, closed: true })),
      () => changeMeeting(request("PUT", MEETING), withId(session.id)),
      () => publishMinutes(request("POST", { body: "We met.", correction: false }), withId(session.id)),
      () => removeMeeting(request("DELETE"), withId(session.id)),
    ]) {
      await expect(act()).rejects.toThrow();
    }
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});
