import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as addCommittee } from "@/app/api/admin/governance/committees/route";
import { DELETE as removeCommittee, PUT as changeCommittee } from "@/app/api/admin/governance/committees/[id]/route";
import { POST as publishMinutes, PUT as saveMinutes } from "@/app/api/admin/governance/meetings/[id]/minutes/route";
import { DELETE as removeMeeting, PUT as changeMeeting } from "@/app/api/admin/governance/meetings/[id]/route";
import { POST as callMeeting } from "@/app/api/admin/governance/meetings/route";
import { DELETE as vacateOffice, PUT as recordOffice } from "@/app/api/admin/governance/offices/[office]/route";
import { PUT as changeRules } from "@/app/api/admin/governance/rules/route";
import { PUT as setModeRoute } from "@/app/api/admin/system/buildings/[id]/mode/route";
import MeetingPage from "@/app/governance/meetings/[id]/page";
import { prisma } from "@/lib/db";
import { GOVERNANCE_RATE_LIMIT } from "@/lib/governance";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { createCommittee, createDraft, createMeeting, createOffice, setMode } from "./helpers/governance";
import { pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin } from "./helpers/session";

// What the keeper of an association's records writes: the voting rules, meetings and their
// minutes, offices and committees. Each action leaves its entry in the admin log, without a
// word that was typed, and is undone when the entry cannot be written.

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const office = (name: string) => ({ params: Promise.resolve({ office: name }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const MEETING = { title: "Autumn assembly", startsAt: "2027-01-12T19:00", place: "Lobby", agenda: "The heat" };

async function association() {
  const building = await createBuilding();
  await setMode(building.id, "association");
  const unit = await createUnit(building.id, { label: "1A" });
  const other = await createUnit(building.id, { label: "1B", isRegistered: false });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  await signInAsAdmin(tenantRep);
  const entry = (fields: Record<string, unknown>) => auditEntry({ buildingId: building.id, actorRole: "tenant_rep", actorId: tenantRep.id, ...fields });
  return { building, unit, other, tenantRep, entry };
}

describe("the voting rules", () => {
  it("are changed and recorded, and not recorded when nothing changed", async () => {
    const a = await association();
    const rules = { quorumPercent: 60, majorityRule: "two_thirds" };
    expect((await changeRules(request("PUT", rules))).status).toBe(200);
    expect((await changeRules(request("PUT", rules))).status).toBe(200);
    expect(await prisma.buildingGovernance.findUnique({ where: { buildingId: a.building.id } })).toMatchObject(rules);
    expect(await auditEntries()).toEqual([a.entry({ kind: "voting_rules_changed", details: { quorum: "60", majority: { code: "majority_two_thirds" } } })]);
  });

  it("are changed by two requests at once, one after the other: neither stops the other", async () => {
    const a = await association();
    const answers = await Promise.all([55, 65].map((quorumPercent) => changeRules(request("PUT", { quorumPercent, majorityRule: "two_thirds" }))));
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect([55, 65]).toContain((await prisma.buildingGovernance.findUniqueOrThrow({ where: { buildingId: a.building.id } })).quorumPercent);
    expect((await auditEntries()).map(({ kind }) => kind)).toEqual(["voting_rules_changed", "voting_rules_changed"]);
  });

  it.each([[9], [101], [0], [-50], [50.5], ["50"], [null], [undefined], [Number.MAX_SAFE_INTEGER]])("take no quorum of %s percent", async (quorumPercent) => {
    await association();
    const before = await everyRow();
    expect((await changeRules(request("PUT", { quorumPercent, majorityRule: "two_thirds" }))).status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("take the majorities on the list and no other, and the database refuses a quorum out of bounds", async () => {
    const a = await association();
    for (const majorityRule of ["half", "", null, "toString"]) expect((await changeRules(request("PUT", { quorumPercent: 50, majorityRule }))).status).toBe(400);
    for (const quorumPercent of [10, 100]) expect((await changeRules(request("PUT", { quorumPercent, majorityRule: "more_than_half" }))).status).toBe(200);
    await expect(prisma.buildingGovernance.update({ where: { buildingId: a.building.id }, data: { quorumPercent: 9 } })).rejects.toThrow();
  });
});

describe("a meeting", () => {
  it("is called, changed and called off, each with an entry that names its day and nothing that was typed", async () => {
    const a = await association();
    const called = await callMeeting(request("POST", MEETING));
    expect(called.status).toBe(201);
    const { id } = (await called.json()) as { id: string };
    expect(await prisma.meeting.findUnique({ where: { id } })).toMatchObject({ title: "Autumn assembly", startsAt: new Date("2027-01-13T00:00:00Z"), place: "Lobby", agenda: "The heat", mode: "association", calledByRole: "tenant_rep" });

    expect((await changeMeeting(request("PUT", MEETING), withId(id))).status).toBe(200); // as it was
    expect((await changeMeeting(request("PUT", { ...MEETING, startsAt: "2027-01-19T19:00" }), withId(id))).status).toBe(200);
    expect((await removeMeeting(request("DELETE"), withId(id))).status).toBe(200);
    expect(await prisma.meeting.count()).toBe(0);
    expect(await auditEntries()).toEqual([
      a.entry({ kind: "meeting_called", subjectId: id, details: { date: "2027-01-12" } }),
      a.entry({ kind: "meeting_changed", subjectId: id, details: { date: "2027-01-19" } }),
      a.entry({ kind: "meeting_removed", subjectId: id, details: { date: "2027-01-19" } }),
    ]);
  });

  it.each([
    ["no title", { title: "" }],
    ["a title that is too long", { title: "x".repeat(201) }],
    ["no time", { startsAt: undefined }],
    ["a time that is none", { startsAt: "2027-03-14T02:30" }],
    ["a place that is not text", { place: 7 }],
    ["an agenda that is too long", { agenda: "x".repeat(10_001) }],
    ["a NUL character in the agenda", { agenda: "The\0heat" }],
  ])("is refused with %s", async (_, fields) => {
    await association();
    expect((await callMeeting(request("POST", { ...MEETING, ...fields }))).status).toBe(400);
    expect(await prisma.meeting.count()).toBe(0);
  });

  it("is not called off while a motion belongs to it", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building);
    await createDraft(a.building, { meetingId: meeting.id });
    expect((await removeMeeting(request("DELETE"), withId(meeting.id))).status).toBe(409);
    expect(await prisma.meeting.count()).toBe(1);
  });
});

describe("minutes", () => {
  it("are a draft nobody else is told of, then published, then corrected in the open", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building);
    expect((await saveMinutes(request("PUT", { body: "Half" }), withId(meeting.id))).status).toBe(200);
    expect(await auditEntries()).toEqual([]);

    expect((await publishMinutes(request("POST", { body: "We met at seven.", correction: false }), withId(meeting.id))).status).toBe(201);
    expect(await prisma.meeting.findUnique({ where: { id: meeting.id } })).toMatchObject({ minutesDraft: "" });
    expect((await publishMinutes(request("POST", { body: "We met at eight.", correction: true }), withId(meeting.id))).status).toBe(201);

    expect(await auditEntries()).toEqual([
      a.entry({ kind: "minutes_published", subjectId: meeting.id, details: { date: "2027-01-11" } }),
      a.entry({ kind: "minutes_corrected", subjectId: meeting.id, details: { date: "2027-01-11" } }),
    ]);
    // Both are read, the first one first, and the second is called a correction.
    expect(pageText(await MeetingPage(withId(meeting.id)))).toMatch(/We met at seven\.[\s\S]*Correction[\s\S]*We met at eight\./);
  });

  it("freeze the meeting: it is neither changed nor called off, by a route or in the database", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building, { minutes: ["We met."] });
    const before = await everyRow();

    expect((await changeMeeting(request("PUT", MEETING), withId(meeting.id))).status).toBe(409);
    expect((await removeMeeting(request("DELETE"), withId(meeting.id))).status).toBe(409);
    await expect(prisma.meeting.update({ where: { id: meeting.id }, data: { agenda: "Other" } })).rejects.toThrow(/record/);
    await expect(prisma.meeting.delete({ where: { id: meeting.id } })).rejects.toThrow(/record/);
    await expect(prisma.meetingMinutes.updateMany({ data: { body: "Other" } })).rejects.toThrow(/added to/);
    await expect(prisma.meetingMinutes.deleteMany()).rejects.toThrow(/added to/);
    await expect(prisma.meeting.update({ where: { id: meeting.id }, data: { mode: "coop" } })).rejects.toThrow(/the mode it was called in/);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("do not go out twice when two keepers publish at the same moment", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building);
    const publish = (body: string) => publishMinutes(request("POST", { body, correction: false }), withId(meeting.id));
    const answers = await Promise.all([publish("One"), publish("Two")]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(await prisma.meetingMinutes.count()).toBe(1);
  });

  it("are refused empty, too long, or without saying whether they are a correction", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building);
    for (const body of [{ body: " ", correction: false }, { body: "x".repeat(30_001), correction: false }, { body: "We met." }, { body: "We met.", correction: "no" }]) {
      expect((await publishMinutes(request("POST", body), withId(meeting.id))).status).toBe(400);
    }
    expect((await publishMinutes(request("POST", { body: "We met.", correction: true }), withId(meeting.id))).status).toBe(409);
    expect(await prisma.meetingMinutes.count()).toBe(0);
  });
});

describe("offices", () => {
  it("are recorded for a unit's present household, replaced and vacated", async () => {
    const a = await association();
    const elect = (unitId: string) => recordOffice(request("PUT", { unitId, electedOn: "2026-11-01" }), office("treasurer"));
    expect((await elect(a.unit.id)).status).toBe(200);
    // The same once more changes nothing, and is not recorded.
    expect((await elect(a.unit.id)).status).toBe(200);
    // A unit nobody has registered can hold one: the page does not say which have.
    expect((await elect(a.other.id)).status).toBe(200);
    const { qrTokenCreatedAt } = a.other;
    expect(await prisma.officeHolder.findMany({ omit: { id: true } })).toEqual([{ buildingId: a.building.id, office: "treasurer", unitId: a.other.id, ownerSince: qrTokenCreatedAt, electedOn: new Date("2026-11-01T00:00:00Z") }]);

    expect((await vacateOffice(request("DELETE"), office("treasurer"))).status).toBe(200);
    expect((await vacateOffice(request("DELETE"), office("treasurer"))).status).toBe(404);
    const recorded = (label: string) => a.entry({ kind: "office_recorded", details: { office: { code: "office_treasurer" }, unit: { unit: label }, date: "2026-11-01" } });
    expect(await auditEntries()).toEqual([recorded("1A"), recorded("1B"), a.entry({ kind: "office_vacated", details: { office: { code: "office_treasurer" } } })]);
  });

  it("are the four on the list, with a day and a unit", async () => {
    const a = await association();
    const body = { unitId: a.unit.id, electedOn: "2026-11-01" };
    for (const name of ["janitor", "", "toString"]) expect((await recordOffice(request("PUT", body), office(name))).status).toBe(404);
    for (const fields of [{ electedOn: "2026-02-30" }, { electedOn: undefined }, { unitId: undefined }, { unitId: 7 }]) {
      expect((await recordOffice(request("PUT", { ...body, ...fields }), office("president"))).status).toBe(400);
    }
    expect((await recordOffice(request("PUT", { ...body, unitId: "nobody" }), office("president"))).status).toBe(404);
    expect(await prisma.officeHolder.count()).toBe(0);
  });
});

describe("committees", () => {
  it("are added, changed and removed, and the log says so without the name", async () => {
    const a = await association();
    const added = await addCommittee(request("POST", { name: " Community Outreach ", unitIds: [a.unit.id, a.unit.id] }));
    expect(added.status).toBe(201);
    const { id } = (await added.json()) as { id: string };
    const seats = () => prisma.committeeSeat.findMany({ select: { unitId: true, ownerSince: true } });
    expect(await prisma.committee.findUnique({ where: { id } })).toMatchObject({ name: "Community Outreach", buildingId: a.building.id });
    expect(await seats()).toEqual([{ unitId: a.unit.id, ownerSince: a.unit.qrTokenCreatedAt }]);

    expect((await changeCommittee(request("PUT", { name: "Outreach", unitIds: [a.other.id] }), withId(id))).status).toBe(200);
    expect(await seats()).toEqual([{ unitId: a.other.id, ownerSince: a.other.qrTokenCreatedAt }]);
    // The same once more changes nothing, and is not recorded.
    expect((await changeCommittee(request("PUT", { name: "Outreach", unitIds: [a.other.id] }), withId(id))).status).toBe(200);
    expect(await seats()).toEqual([{ unitId: a.other.id, ownerSince: a.other.qrTokenCreatedAt }]);
    expect((await removeCommittee(request("DELETE"), withId(id))).status).toBe(200);
    expect(await prisma.committeeSeat.count()).toBe(0);
    expect(await auditEntries()).toEqual(["committee_added", "committee_changed", "committee_removed"].map((kind) => a.entry({ kind, subjectId: id })));
  });

  it("have a name of their own, a list of units of the building, and a limit", async () => {
    const a = await association();
    await createCommittee(a.building, "Safety");
    const second = await createCommittee(a.building, "Legal");
    expect((await addCommittee(request("POST", { name: "Safety", unitIds: [] }))).status).toBe(409);
    expect((await changeCommittee(request("PUT", { name: "Safety", unitIds: [] }), withId(second.id))).status).toBe(409);
    for (const body of [{ name: "", unitIds: [] }, { name: "x".repeat(61), unitIds: [] }, { name: "New" }, { name: "New", unitIds: "1A" }, { name: "New", unitIds: [7] }, { name: "New", unitIds: ["nul\0"] }]) {
      expect((await addCommittee(request("POST", body))).status).toBe(400);
    }
    expect((await addCommittee(request("POST", { name: "New", unitIds: ["nobody"] }))).status).toBe(404);
    await prisma.committee.createMany({ data: Array.from({ length: 28 }, (_, n) => ({ buildingId: a.building.id, name: `Committee ${n}` })) });
    expect((await addCommittee(request("POST", { name: "One too many", unitIds: [] }))).status).toBe(409);
  });
});

describe("when the entry in the admin log cannot be written", () => {
  beforeEach(refuseAuditEntries);
  afterEach(acceptAuditEntries);

  const ACTIONS: [string, (a: Awaited<ReturnType<typeof association>>, ids: { meeting: string; committee: string }) => Promise<Response>][] = [
    ["the voting rules", () => changeRules(request("PUT", { quorumPercent: 60, majorityRule: "two_thirds" }))],
    ["calling a meeting", () => callMeeting(request("POST", MEETING))],
    ["changing a meeting", (_, { meeting }) => changeMeeting(request("PUT", MEETING), withId(meeting))],
    ["calling off a meeting", (_, { meeting }) => removeMeeting(request("DELETE"), withId(meeting))],
    ["publishing minutes", (_, { meeting }) => publishMinutes(request("POST", { body: "We met.", correction: false }), withId(meeting))],
    ["recording an office", (a) => recordOffice(request("PUT", { unitId: a.unit.id, electedOn: "2026-11-01" }), office("secretary"))],
    ["vacating an office", () => vacateOffice(request("DELETE"), office("president"))],
    ["adding a committee", (a) => addCommittee(request("POST", { name: "Legal", unitIds: [a.unit.id] }))],
    ["changing a committee", (_, { committee }) => changeCommittee(request("PUT", { name: "Legal", unitIds: [] }), withId(committee))],
    ["removing a committee", (_, { committee }) => removeCommittee(request("DELETE"), withId(committee))],
  ];

  it.each(ACTIONS)("%s is undone", async (_, act) => {
    const a = await association();
    const meeting = await createMeeting(a.building);
    const committee = await createCommittee(a.building, "Safety", [a.unit]);
    await createOffice(a.unit, "president");
    const before = await everyRow();
    await expect(act(a, { meeting: meeting.id, committee: committee.id })).rejects.toThrow();
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("a building's mode is as it was", async () => {
    const a = await association();
    await signInAsAdmin(await createAdmin("system_admin", null));
    const before = await everyRow();
    await expect(setModeRoute(request("PUT", { mode: "none" }), withId(a.building.id))).rejects.toThrow();
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

it("one admin makes a limited number of changes an hour", async () => {
  await association();
  const same = () => changeRules(request("PUT", { quorumPercent: 50, majorityRule: "more_than_half" }));
  for (let n = 0; n < GOVERNANCE_RATE_LIMIT.limit; n++) expect((await same()).status).toBe(200);
  const refused = await same();
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
});
