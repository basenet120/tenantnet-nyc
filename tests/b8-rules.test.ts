import { describe, expect, it } from "vitest";
import { POST as addCommittee } from "@/app/api/admin/governance/committees/route";
import { DELETE as removeCommittee, PUT as changeCommittee } from "@/app/api/admin/governance/committees/[id]/route";
import { POST as publishMinutes, PUT as saveMinutes } from "@/app/api/admin/governance/meetings/[id]/minutes/route";
import { DELETE as removeMeeting, PUT as changeMeeting } from "@/app/api/admin/governance/meetings/[id]/route";
import { POST as callMeeting } from "@/app/api/admin/governance/meetings/route";
import { POST as closeRoute } from "@/app/api/admin/governance/motions/[id]/close/route";
import { POST as openRoute } from "@/app/api/admin/governance/motions/[id]/open/route";
import { DELETE as removeDraft, PUT as changeDraft } from "@/app/api/admin/governance/motions/[id]/route";
import { POST as writeDraft } from "@/app/api/admin/governance/motions/route";
import { DELETE as vacateOffice, PUT as recordOffice } from "@/app/api/admin/governance/offices/[office]/route";
import { PUT as changeRules } from "@/app/api/admin/governance/rules/route";
import { PUT as setModeRoute } from "@/app/api/admin/system/buildings/[id]/mode/route";
import { POST as voteRoute } from "@/app/api/governance/motions/[id]/vote/route";
import MeetingPage from "@/app/governance/meetings/[id]/page";
import MotionPage from "@/app/governance/motions/[id]/page";
import OfficesPage from "@/app/governance/offices/page";
import GovernancePage from "@/app/governance/page";
import { prisma } from "@/lib/db";
import { committeeWhere, governanceOf, meetingWhere, motionWhere, officeWhere } from "@/lib/governance";
import { PERMISSIONS, permissionsFor, type AdminViewer, type Permission } from "@/lib/permissions";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit } from "./helpers/factories";
import { castDirectly, createCommittee, createDraft, createMeeting, createOffice, createOpenMotion, setMode } from "./helpers/governance";
import { NOT_FOUND, elementsNamed, pageText, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

// Who is shown an association, and who keeps its records: the rule in src/lib/governance.ts
// asked with every kind of viewer, every page and every route. What a vote tells whom is in
// b8-motions.test.ts.

const TITLES = { meeting: "Autumn assembly", open: "Hire a lawyer", closed: "Paint the lobby", draft: "Withhold the rent" };
const MINUTES = "Unit 1A chaired.";
const MINUTES_DRAFT = "Half-written minutes";
const ALL = Object.keys(PERMISSIONS) as Permission[];
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });

/** An association with something of everything in it. */
async function scene() {
  const building = await createBuilding({ name: "Home House" });
  await setMode(building.id, "association");
  const unit = await createUnit(building.id, { label: "1A" });
  const neighbour = await createUnit(building.id, { label: "1B" });
  const voters = [{ unit }, { unit: neighbour }];
  const meeting = await createMeeting(building, { title: TITLES.meeting, agenda: "The heat", minutes: [MINUTES], minutesDraft: MINUTES_DRAFT });
  const upcoming = await createMeeting(building, { title: "Winter assembly" });
  const open = await createOpenMotion(building, voters, { title: TITLES.open });
  const closed = await createOpenMotion(building, voters, { title: TITLES.closed, meetingId: meeting.id });
  await castDirectly(closed.id, unit, "yes");
  await prisma.motion.update({ where: { id: closed.id }, data: { status: "closed", closedAt: new Date(), outcome: "passed", yesUnits: 1, noUnits: 0, abstainUnits: 0, yesWeight: 1, noWeight: 0, abstainWeight: 0 } });
  const draft = await createDraft(building, { title: TITLES.draft });
  await createOffice(unit, "president");
  const committee = await createCommittee(building, "Safety", [neighbour]);
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);
  return { building, unit, neighbour, meeting, upcoming, open, closed, draft, committee, tenantRep, mgmtRep, systemAdmin };
}

type Scene = Awaited<ReturnType<typeof scene>>;

const viewer = (s: Scene, side: unknown, permissions: unknown) => ({ type: "admin", side, permissions, buildingId: s.building.id }) as AdminViewer;
const unitViewer = (unit: { id: string; buildingId: string; qrTokenCreatedAt: Date }) => ({ type: "unit" as const, unitId: unit.id, buildingId: unit.buildingId, since: unit.qrTokenCreatedAt });

/** Everything the rule gives a viewer. */
async function shown(v: Parameters<typeof meetingWhere>[0]) {
  return {
    mode: (await governanceOf(v))?.mode ?? null,
    meetings: await prisma.meeting.count({ where: meetingWhere(v) }),
    motions: (await prisma.motion.findMany({ where: motionWhere(v), select: { status: true } })).map((motion) => motion.status as string).sort(),
    offices: await prisma.officeHolder.count({ where: officeWhere(v) }),
    committees: await prisma.committee.count({ where: committeeWhere(v) }),
  };
}

const THE_BUILDING = { mode: "association", meetings: 2, motions: ["closed", "open"], offices: 1, committees: 1 };
const A_KEEPER = { ...THE_BUILDING, motions: ["closed", "draft", "open"] };
const NOTHING = { mode: null, meetings: 0, motions: [], offices: 0, committees: 0 };

describe("the rule", () => {
  it("gives the units and the tenant side what the building is told, and drafts to whoever keeps them", async () => {
    const s = await scene();
    expect(await shown(unitViewer(s.unit))).toEqual(THE_BUILDING);
    expect(await shown(viewer(s, "tenant", []))).toEqual(THE_BUILDING);
    expect(await shown(viewer(s, "tenant", permissionsFor("tenant").filter((permission) => permission !== "association")))).toEqual(THE_BUILDING);
    expect(await shown(viewer(s, "tenant", ["association"]))).toEqual(A_KEEPER);
    expect(await shown(adminViewer("tenant_rep", s.building.id))).toEqual(A_KEEPER);
    expect(await shown(adminViewer("system_admin", s.building.id))).toEqual(A_KEEPER);
  });

  it("gives the management side nothing, whatever it carries, and neither a viewer whose side it does not know", async () => {
    const s = await scene();
    for (const side of ["management", "Tenant", "board", "", undefined, null]) {
      for (const permissions of [[], ["comment"], ["association"], ALL]) expect(await shown(viewer(s, side, permissions)), `${String(side)} ${String(permissions)}`).toEqual(NOTHING);
    }
    expect(await shown(adminViewer("mgmt_rep", s.building.id))).toEqual(NOTHING);
  });

  it("gives nothing without a building: not even to a system admin, and never every building", async () => {
    const s = await scene();
    for (const buildingId of [null, undefined, ""]) {
      expect(await shown({ ...viewer(s, "tenant", ALL), buildingId } as never)).toEqual(NOTHING);
      expect(await shown({ ...unitViewer(s.unit), buildingId } as never)).toEqual(NOTHING);
    }
  });

  it("gives nobody anything when the building has no mode, and everything back when it has it again", async () => {
    const s = await scene();
    await setMode(s.building.id, "none");
    for (const v of [unitViewer(s.unit), adminViewer("tenant_rep", s.building.id), adminViewer("system_admin", s.building.id)]) expect(await shown(v)).toEqual(NOTHING);
    await setMode(s.building.id, "association");
    expect(await shown(adminViewer("tenant_rep", s.building.id))).toEqual(A_KEEPER);

    // A building that never had one.
    await prisma.buildingGovernance.deleteMany();
    expect(await shown(adminViewer("system_admin", s.building.id))).toEqual(NOTHING);
  });
});

const PAGES: { page: string; load: (s: Scene) => Promise<unknown> }[] = [
  { page: "/governance", load: () => GovernancePage() },
  { page: "/governance/offices", load: () => OfficesPage() },
  { page: "/governance/meetings/[id]", load: (s) => MeetingPage(withId(s.meeting.id)) },
  { page: "/governance/motions/[id], open", load: (s) => MotionPage(withId(s.open.id)) },
  { page: "/governance/motions/[id], closed", load: (s) => MotionPage(withId(s.closed.id)) },
];

describe("the pages", () => {
  const FORMS = ["MeetingForm", "MinutesForm", "MotionForm", "RulesForm", "RemoveMeeting", "DraftActions", "CloseMotion", "OfficeForm", "VacateOffice", "CommitteeForm"];
  const formsOn = (page: unknown) => FORMS.filter((name) => elementsNamed(page, name).length > 0);

  it("show a unit the records, and nothing to keep them with", async () => {
    const s = await scene();
    await signInAsUnit(s.unit);

    for (const { page, load } of PAGES) {
      const shownPage = await load(s);
      expect(formsOn(shownPage), page).toEqual([]);
      expect(pageText(shownPage), page).not.toMatch(new RegExp(`${TITLES.draft}|${MINUTES_DRAFT}`));
    }
    const home = pageText(await GovernancePage());
    for (const title of [TITLES.meeting, TITLES.open, TITLES.closed]) expect(home).toContain(title);
    expect(pageText(await MeetingPage(withId(s.meeting.id)))).toContain(MINUTES);
    const offices = pageText(await OfficesPage());
    expect(offices).toContain("1A");
    expect(offices).toContain("Safety");
    await expect(MotionPage(withId(s.draft.id))).rejects.toMatchObject(NOT_FOUND);
  });

  it("show an admin on the tenant side without the permission what a unit is shown, and no vote of its own", async () => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Treasurer", permissions: ["comment", "post"] }), s.building.id));
    for (const { page, load } of PAGES) expect(formsOn(await load(s)), page).toEqual([]);
    expect(elementsNamed(await MotionPage(withId(s.open.id)), "VoteForm")).toEqual([]);
    await expect(MotionPage(withId(s.draft.id))).rejects.toMatchObject(NOT_FOUND);
  });

  it.each(["tenantRep", "secretary", "systemAdmin"] as const)("show %s the drafts and the forms", async (who) => {
    const s = await scene();
    const secretary = await createAdminWithRole(await createRole({ name: "Secretary", permissions: ["association"] }), s.building.id);
    await signInAsAdmin(who === "secretary" ? secretary : s[who], s.building.id);

    const home = await GovernancePage();
    expect(formsOn(home)).toEqual(["MeetingForm", "MotionForm", "RulesForm"]);
    expect(pageText(home)).toContain(TITLES.draft);
    expect(formsOn(await MotionPage(withId(s.draft.id)))).toEqual(["MotionForm", "DraftActions"]);
    expect(formsOn(await MotionPage(withId(s.open.id)))).toEqual(["CloseMotion"]);
    expect(formsOn(await MotionPage(withId(s.closed.id)))).toEqual([]);
    // Published minutes: a correction can be written, the meeting itself cannot be changed.
    expect(elementsNamed(await MeetingPage(withId(s.meeting.id)), "MinutesForm")).toEqual([expect.objectContaining({ draft: MINUTES_DRAFT, correction: true })]);
    expect(formsOn(await MeetingPage(withId(s.meeting.id)))).toEqual(["MinutesForm", "MotionForm"]);
    expect(formsOn(await MeetingPage(withId(s.upcoming.id)))).toEqual(["MeetingForm", "MinutesForm", "MotionForm", "RemoveMeeting"]);
    expect(formsOn(await OfficesPage())).toEqual(["OfficeForm", "VacateOffice", "CommitteeForm"]);
    expect(elementsNamed(await MotionPage(withId(s.open.id)), "VoteForm")).toEqual([]);
  });

  it.each(PAGES)("$page does not exist for the management side, whatever its role", async ({ load }) => {
    const s = await scene();
    const manager = await createAdminWithRole(await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] }), s.building.id);
    for (const admin of [s.mgmtRep, manager]) {
      await signInAsAdmin(admin);
      await expect(load(s)).rejects.toMatchObject(NOT_FOUND);
    }
  });

  it.each(PAGES)("$page does not exist in a building with no mode, sends a visitor away and a system admin to choose a building", async ({ load }) => {
    const s = await scene();
    signOut();
    await expect(load(s)).rejects.toMatchObject(redirectTo("/"));
    await signInAsAdmin(s.systemAdmin);
    await expect(load(s)).rejects.toMatchObject(redirectTo("/admin/system"));

    await setMode(s.building.id, "none");
    for (const signIn of [() => signInAsUnit(s.unit), () => signInAsAdmin(s.tenantRep), () => signInAsAdmin(s.systemAdmin, s.building.id)]) {
      await signIn();
      await expect(load(s)).rejects.toMatchObject(NOT_FOUND);
    }
  });

  it("answer an id that is not there, or is no id at all, with 404", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    for (const id of ["nothing", "nul\0"]) {
      await expect(MeetingPage(withId(id))).rejects.toMatchObject(NOT_FOUND);
      await expect(MotionPage(withId(id))).rejects.toMatchObject(NOT_FOUND);
    }
  });
});

const meetingBody = { title: "Meeting", startsAt: "2027-01-12T19:00" };
/** Every route that keeps the records, with a request that a keeper may make. */
const ROUTES: { route: string; ask: (s: Scene) => Promise<Response> }[] = [
  { route: "PUT rules", ask: () => changeRules(request("PUT", { quorumPercent: 60, majorityRule: "two_thirds" })) },
  { route: "POST meetings", ask: () => callMeeting(request("POST", meetingBody)) },
  { route: "PUT meetings/[id]", ask: (s) => changeMeeting(request("PUT", meetingBody), withId(s.upcoming.id)) },
  { route: "DELETE meetings/[id]", ask: (s) => removeMeeting(request("DELETE"), withId(s.upcoming.id)) },
  { route: "PUT meetings/[id]/minutes", ask: (s) => saveMinutes(request("PUT", { body: "Draft" }), withId(s.upcoming.id)) },
  { route: "POST meetings/[id]/minutes", ask: (s) => publishMinutes(request("POST", { body: "Minutes", correction: false }), withId(s.upcoming.id)) },
  { route: "POST motions", ask: () => writeDraft(request("POST", { title: "Motion", anonymous: false })) },
  { route: "PUT motions/[id]", ask: (s) => changeDraft(request("PUT", { title: "Motion", anonymous: false }), withId(s.draft.id)) },
  { route: "DELETE motions/[id]", ask: (s) => removeDraft(request("DELETE"), withId(s.draft.id)) },
  { route: "POST motions/[id]/open", ask: (s) => openRoute(request("POST"), withId(s.draft.id)) },
  { route: "POST motions/[id]/close", ask: (s) => closeRoute(request("POST"), withId(s.open.id)) },
  { route: "PUT offices/[office]", ask: (s) => recordOffice(request("PUT", { unitId: s.unit.id, electedOn: "2026-11-01" }), { params: Promise.resolve({ office: "treasurer" }) }) },
  { route: "DELETE offices/[office]", ask: () => vacateOffice(request("DELETE"), { params: Promise.resolve({ office: "president" }) }) },
  { route: "POST committees", ask: (s) => addCommittee(request("POST", { name: "Legal", unitIds: [s.unit.id] })) },
  { route: "PUT committees/[id]", ask: (s) => changeCommittee(request("PUT", { name: "Legal", unitIds: [] }), withId(s.committee.id)) },
  { route: "DELETE committees/[id]", ask: (s) => removeCommittee(request("DELETE"), withId(s.committee.id)) },
];

describe.each(ROUTES)("$route", ({ ask }) => {
  /** The status, with nothing changed. */
  async function refused(s: Scene) {
    const before = await everyRow();
    const answer = await ask(s);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    return answer.status;
  }

  it("is open to a role that holds `association` and nothing else", async () => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Secretary", permissions: ["association"] }), s.building.id));
    expect([200, 201]).toContain((await ask(s)).status);
  });

  it("is refused to a visitor, a unit, and every role without the permission", async () => {
    const s = await scene();
    signOut();
    expect(await refused(s)).toBe(401);
    await signInAsUnit(s.unit);
    expect(await refused(s)).toBe(401);
    const without = permissionsFor("tenant").filter((permission) => permission !== "association");
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "All But One", permissions: without }), s.building.id));
    expect(await refused(s)).toBe(403);
    await signInAsAdmin(s.systemAdmin);
    expect(await refused(s)).toBe(400);
  });

  it("answers a management rep the same whether or not the building has an association", async () => {
    const s = await scene();
    await signInAsAdmin(s.mgmtRep);
    const before = await everyRow();
    const answers = [];
    for (const mode of ["association", "none"] as const) {
      await setMode(s.building.id, mode);
      const answer = await ask(s);
      answers.push(`${answer.status} ${await answer.text()}`);
    }
    await setMode(s.building.id, "association");
    expect(answers[0]).toBe(answers[1]);
    expect(answers[0]).toMatch(/^403/);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is refused in a building with no mode", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    await setMode(s.building.id, "none");
    expect(await refused(s)).toBe(404);
  });
});

describe("POST /api/governance/motions/[id]/vote", () => {
  it("answers a unit in a building with no mode as about a motion that is not there, and a visitor with 401", async () => {
    const s = await scene();
    await setMode(s.building.id, "none");
    await signInAsUnit(s.unit);
    expect((await voteRoute(request("POST", { choice: "yes" }), withId(s.open.id))).status).toBe(404);
    signOut();
    expect((await voteRoute(request("POST", { choice: "yes" }), withId(s.open.id))).status).toBe(401);
  });

  it("answers the management side the same for a motion that exists and one that does not", async () => {
    const s = await scene();
    await signInAsAdmin(s.mgmtRep);
    const answers = [];
    for (const id of [s.open.id, "nothing"]) {
      const answer = await voteRoute(request("POST", { choice: "yes" }), withId(id));
      answers.push(`${answer.status} ${await answer.text()}`);
    }
    expect(answers[0]).toBe(answers[1]);
  });
});

describe("PUT /api/admin/system/buildings/[id]/mode", () => {
  const ask = (id: string, mode: unknown) => setModeRoute(request("PUT", { mode }), withId(id));

  it("is a system admin's alone: everyone else is answered 401, and nothing changes", async () => {
    const s = await scene();
    const officer = await createAdminWithRole(await createRole({ name: "Officer", permissions: permissionsFor("tenant") }), s.building.id);
    for (const signIn of [async () => signOut(), () => signInAsUnit(s.unit), () => signInAsAdmin(s.tenantRep), () => signInAsAdmin(s.mgmtRep), () => signInAsAdmin(officer)]) {
      await signIn();
      const before = await everyRow();
      expect((await ask(s.building.id, "none")).status).toBe(401);
      expect(rowsChanged(before, await everyRow())).toEqual([]);
    }
  });

  it("records the change in that building's log, whichever building the system admin has entered, and nothing for no change", async () => {
    const building = await createBuilding();
    const admin = await createAdmin("system_admin", null);
    await signInAsAdmin(admin);
    const kinds = () => prisma.auditLogEntry.findMany({ select: { buildingId: true, kind: true, details: true }, orderBy: { createdAt: "asc" } });

    expect((await ask(building.id, "association")).status).toBe(200);
    expect((await ask(building.id, "association")).status).toBe(200);
    expect(await kinds()).toEqual([{ buildingId: building.id, kind: "governance_mode_changed", details: { from: { code: "mode_none" }, to: { code: "mode_association" } } }]);
    expect(await prisma.buildingGovernance.findMany({ select: { mode: true, quorumPercent: true, majorityRule: true } })).toEqual([{ mode: "association", quorumPercent: 50, majorityRule: "more_than_half" }]);
  });

  it("turns off without deleting anything", async () => {
    const s = await scene();
    await signInAsAdmin(s.systemAdmin);
    const before = await everyRow();
    expect((await ask(s.building.id, "none")).status).toBe(200);
    expect(rowsChanged(before, await everyRow()).map(({ table, change }) => [table, change]).sort()).toEqual([["audit_log", "added"], ["building_governance", "changed"]]);
  });

  it.each(["coop", "condo"])("does not make a %s of an association that has a meeting or a motion, with or without a stop at none", async (board) => {
    const building = await createBuilding();
    const admin = await createAdmin("system_admin", null);
    await signInAsAdmin(admin);
    await setMode(building.id, "association");
    const draft = await createDraft(building);

    expect((await ask(building.id, board)).status).toBe(409);
    expect((await ask(building.id, "none")).status).toBe(200);
    expect((await ask(building.id, board)).status).toBe(409);
    // A meeting alone is as good a reason.
    await prisma.motion.delete({ where: { id: draft.id } });
    await setMode(building.id, "association");
    await createMeeting(building);
    expect((await ask(building.id, board)).status).toBe(409);
    // Back to what it was is no change of kind.
    await ask(building.id, "none");
    expect((await ask(building.id, "association")).status).toBe(200);
    // With neither it may still choose.
    await prisma.meeting.deleteMany();
    expect((await ask(building.id, board)).status).toBe(200);
  });

  it.each(["coop", "condo"] as const)("does not make an association of a %s that has an open meeting or a motion, and lets it become the other board", async (board) => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("system_admin", null));
    await setMode(building.id, board);
    const draft = await createDraft(building);

    expect((await ask(building.id, "association")).status).toBe(409);
    expect((await ask(building.id, "none")).status).toBe(200);
    expect((await ask(building.id, "association")).status).toBe(409);
    await prisma.motion.delete({ where: { id: draft.id } });
    await setMode(building.id, board);
    await createMeeting(building);
    expect((await ask(building.id, "association")).status).toBe(409);
    expect((await ask(building.id, board === "coop" ? "condo" : "coop")).status).toBe(200);
    await prisma.meeting.deleteMany();
    expect((await ask(building.id, "association")).status).toBe(200);
  });

  it("refuses a mode it does not know (400) and a building that is not there (404)", async () => {
    const s = await scene();
    await signInAsAdmin(s.systemAdmin);
    for (const mode of ["board", "", null, undefined, true, ["association"]]) expect((await ask(s.building.id, mode)).status).toBe(400);
    for (const id of ["nothing", "nul\0"]) expect((await ask(id, "association")).status).toBe(404);
  });
});
