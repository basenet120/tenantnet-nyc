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
import { PUT as setModeRoute } from "@/app/api/admin/system/buildings/[id]/mode/route";
import { POST as voteRoute } from "@/app/api/governance/motions/[id]/vote/route";
import MeetingPage from "@/app/governance/meetings/[id]/page";
import MotionPage from "@/app/governance/motions/[id]/page";
import OfficesPage from "@/app/governance/offices/page";
import GovernancePage from "@/app/governance/page";
import { prisma } from "@/lib/db";
import { BUILDING_ACCOUNTS, BY_ADMINS, CALLERS, MARK, changesMadeBy, expectNothingOfOther, expectOutOfReach, fromOther, twoBuildings, type Attempt } from "./helpers/cross-building";
import { createCommittee, createDraft, createMeeting, createOffice, createOpenMotion, setMode } from "./helpers/governance";
import { NOT_FOUND } from "./helpers/page";
import { apiRequest } from "./helpers/request";

// Phase B8, asked about from another building: meetings, motions, votes, offices and
// committees. Both buildings are associations. Who sees what inside one is in b8-rules.test.ts.

async function twoAssociations() {
  const f = await twoBuildings();
  await setMode(f.home.building.id, "association");
  await setMode(f.other.building.id, "association");
  const homeMeeting = await createMeeting(f.home.building, { title: "Home assembly" });
  const homeDraft = await createDraft(f.home.building, { title: "Home draft" });
  const homeMotion = await createOpenMotion(f.home.building, [{ unit: f.home.unit }], { title: "Home motion" });
  await createCommittee(f.home.building, "Home committee", [f.home.unit]);

  const meeting = await createMeeting(f.other.building, { title: `${MARK} assembly`, agenda: `${MARK} agenda`, minutesDraft: `${MARK} draft` });
  const held = await createMeeting(f.other.building, { title: `${MARK} past assembly`, minutes: [`${MARK} minutes`] });
  const draft = await createDraft(f.other.building, { title: `${MARK} draft motion` });
  const motion = await createOpenMotion(f.other.building, [{ unit: f.other.unit }], { title: `${MARK} motion`, body: `${MARK} text` });
  const office = await createOffice(f.other.unit, "president");
  const committee = await createCommittee(f.other.building, `${MARK} committee`, [f.other.unit]);
  f.other.ids.push(meeting.id, held.id, draft.id, motion.id, office.id, committee.id);
  return { ...f, home: { ...f.home, meeting: homeMeeting, draft: homeDraft, motion: homeMotion }, other: { ...f.other, meeting, held, draft, motion, committee } };
}

type Fixture = Awaited<ReturnType<typeof twoAssociations>>;
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const attempt = (name: string, ask: (f: Fixture) => Promise<Response>, status: Attempt["status"] = BY_ADMINS): Attempt => ({ attempt: name, request: (f) => ask(f as Fixture), status });
const MEETING = { title: "Mine now", startsAt: "2027-01-12T19:00" };

const ATTEMPTS: Attempt[] = [
  attempt("PUT meetings/[id]", (f) => changeMeeting(request("PUT", MEETING), withId(f.other.meeting.id))),
  attempt("DELETE meetings/[id]", (f) => removeMeeting(request("DELETE"), withId(f.other.meeting.id))),
  attempt("PUT meetings/[id]/minutes", (f) => saveMinutes(request("PUT", { body: "Mine" }), withId(f.other.meeting.id))),
  attempt("POST meetings/[id]/minutes", (f) => publishMinutes(request("POST", { body: "Mine", correction: false }), withId(f.other.meeting.id))),
  attempt("POST motions for its meeting", (f) => writeDraft(request("POST", { title: "Mine", anonymous: false, meetingId: f.other.meeting.id }))),
  attempt("PUT motions/[id] of its own, for the other's meeting", (f) => changeDraft(request("PUT", { title: "Mine", anonymous: false, meetingId: f.other.meeting.id }), withId(f.home.draft.id))),
  attempt("PUT motions/[id]", (f) => changeDraft(request("PUT", { title: "Mine", anonymous: false }), withId(f.other.draft.id))),
  attempt("DELETE motions/[id]", (f) => removeDraft(request("DELETE"), withId(f.other.draft.id))),
  attempt("POST motions/[id]/open", (f) => openRoute(request("POST"), withId(f.other.draft.id))),
  attempt("POST motions/[id]/close", (f) => closeRoute(request("POST"), withId(f.other.motion.id))),
  attempt("POST vote", (f) => voteRoute(request("POST", { choice: "yes" }), withId(f.other.motion.id)), { unit: 404, tenantRep: 403, mgmtRep: 403, systemAdmin: 403 }),
  attempt("PUT offices/[office] for its unit", (f) => recordOffice(request("PUT", { unitId: f.other.unit.id, electedOn: "2026-11-01" }), { params: Promise.resolve({ office: "secretary" }) })),
  attempt("DELETE offices/[office] that only the other has filled", () => vacateOffice(request("DELETE"), { params: Promise.resolve({ office: "president" }) })),
  attempt("POST committees with its unit", (f) => addCommittee(request("POST", { name: "Mine", unitIds: [f.home.unit.id, f.other.unit.id] }))),
  attempt("PUT committees/[id]", (f) => changeCommittee(request("PUT", { name: "Mine", unitIds: [] }), withId(f.other.committee.id))),
  attempt("DELETE committees/[id]", (f) => removeCommittee(request("DELETE"), withId(f.other.committee.id))),
];

describe.each(CALLERS)("the association of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("is out of reach of $attempt", async (one) => {
    await expectOutOfReach(await twoAssociations(), caller, one);
  });

  it("has no pages", async () => {
    const f = await twoAssociations();
    await f.signInAs[caller]();
    for (const id of [f.other.meeting.id, f.other.held.id]) await expect(MeetingPage(withId(id))).rejects.toMatchObject(NOT_FOUND);
    for (const id of [f.other.motion.id, f.other.draft.id]) await expect(MotionPage(withId(id))).rejects.toMatchObject(NOT_FOUND);
  });

  it("is neither read nor shown by the pages of the caller's own", async () => {
    const f = await twoAssociations();
    await f.signInAs[caller]();
    const pages: [() => Promise<unknown>, string][] = [
      [() => GovernancePage(), "Home motion"],
      [() => OfficesPage(), "Home committee"],
      [() => MeetingPage(withId(f.home.meeting.id)), "Home assembly"],
      [() => MotionPage(withId(f.home.motion.id)), "Home motion"],
    ];
    for (const [page, own] of pages) {
      if (caller === "mgmtRep") await expect(page()).rejects.toMatchObject(NOT_FOUND);
      else expect(await expectNothingOfOther(f, page)).toContain(own);
    }
  });
});

describe("a request that names another building", () => {
  it.each(BUILDING_ACCOUNTS)("does not set its mode, for $who", async ({ caller }) => {
    const f = await twoAssociations();
    await expectOutOfReach(f, caller, attempt("PUT mode", (one) => setModeRoute(request("PUT", { mode: "none" }), withId(one.other.building.id)), { unit: 401, tenantRep: 401, mgmtRep: 401, systemAdmin: 200 }));
  });

  it("calls a meeting and freezes voters in the caller's own building all the same", async () => {
    const f = await twoAssociations();
    await f.signInAs.tenantRep();

    const called = await changesMadeBy(() => callMeeting(request("POST", { ...MEETING, buildingId: f.other.building.id, id: f.other.meeting.id })));
    expect(called.response.status).toBe(201);
    expect(fromOther(await called.response.text(), f)).toEqual([]);
    expect(called.changes.filter(({ table }) => table === "meetings").map(({ change, row }) => [change, row.building_id])).toEqual([["added", f.home.building.id]]);

    expect((await openRoute(request("POST", { buildingId: f.other.building.id }), withId(f.home.draft.id))).status).toBe(200);
    expect(await prisma.motionSeat.findMany({ where: { motionId: f.home.draft.id }, select: { unitId: true } })).toEqual([{ unitId: f.home.unit.id }]);
  });
});
