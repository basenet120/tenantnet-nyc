import { describe, expect, it } from "vitest";
import { DELETE as removeFigure, PUT as changeFigure } from "@/app/api/admin/governance/figures/[id]/route";
import { POST as addFigure } from "@/app/api/admin/governance/figures/route";
import { DELETE as removeMeeting, PUT as changeMeeting } from "@/app/api/admin/governance/meetings/[id]/route";
import { POST as writeDraft } from "@/app/api/admin/governance/motions/route";
import { PUT as enterWeights } from "@/app/api/admin/governance/weights/route";
import FinancesPage from "@/app/governance/finances/page";
import MeetingPage from "@/app/governance/meetings/[id]/page";
import MotionPage from "@/app/governance/motions/[id]/page";
import GovernancePage from "@/app/governance/page";
import WeightsPage from "@/app/governance/weights/page";
import { prisma } from "@/lib/db";
import { CALLERS, MARK, expectNothingOfOther, expectOutOfReach, twoBuildings, type Attempt } from "./helpers/cross-building";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdminWithRole, createRole, giveRole } from "./helpers/factories";
import { createFigure, createMeeting, createOpenMotion, createWeight, setMode } from "./helpers/governance";
import { NOT_FOUND } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin } from "./helpers/session";

// Phase B9, asked about from another building: closed sessions, weights and figures. Both
// buildings have a board. Who sees what inside one is in b9-board.test.ts.

async function twoBoards() {
  const f = await twoBuildings();
  for (const { building } of [f.home, f.other]) await setMode(building.id, "coop");
  await createMeeting(f.home.building, { title: "Home meeting" });
  await createFigure(f.home.building, { name: "Home figure" });
  await createWeight(f.home.unit, { shares: 100 });

  const open = await createMeeting(f.other.building, { title: `${MARK} meeting` });
  const closed = await createMeeting(f.other.building, { title: `${MARK} session`, closed: true });
  const motion = await createOpenMotion(f.other.building, [{ unit: f.other.unit }], { title: `${MARK} motion`, meetingId: open.id });
  const figure = await createFigure(f.other.building, { name: `${MARK} figure` });
  const weight = await createWeight(f.other.unit, { shares: 77 });
  f.other.ids.push(open.id, closed.id, motion.id, figure.id, weight.id);
  return { ...f, other: { ...f.other, open, closed, motion, figure } };
}

type Fixture = Awaited<ReturnType<typeof twoBoards>>;
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const LINE = { kind: "income", year: 2027, name: "Mine", planned: "1" };

const ROUTES: [string, (f: Fixture) => Promise<Response>][] = [
  ["PUT weights of its unit", (f) => enterWeights(request("PUT", { weights: [{ unitId: f.other.unit.id, weight: "1" }] }))],
  ["PUT weights of both units", (f) => enterWeights(request("PUT", { weights: [{ unitId: f.home.unit.id, weight: "1" }, { unitId: f.other.unit.id, weight: "1" }] }))],
  ["PUT figures/[id]", (f) => changeFigure(request("PUT", LINE), withId(f.other.figure.id))],
  ["DELETE figures/[id]", (f) => removeFigure(request("DELETE"), withId(f.other.figure.id))],
  ["PUT meetings/[id], closed", (f) => changeMeeting(request("PUT", { title: "Mine", startsAt: "2027-01-12T19:00" }), withId(f.other.closed.id))],
  ["DELETE meetings/[id], closed", (f) => removeMeeting(request("DELETE"), withId(f.other.closed.id))],
  ["POST motions for its meeting", (f) => writeDraft(request("POST", { title: "Mine", anonymous: false, meetingId: f.other.open.id }))],
];

describe("a board member of one building, holding everything a building has", () => {
  const signIn = async (f: Fixture) => signInAsAdmin(await createAdminWithRole(await createRole({ name: "Home board" }), f.home.building.id));

  it.each(ROUTES)("is told that it does not exist by %s of the other", async (_, ask) => {
    const f = await twoBoards();
    await signIn(f);
    const before = await everyRow();
    const answer = await ask(f);
    expect(answer.status).toBe(404);
    expect(await answer.text()).not.toContain(MARK);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is neither read nor shown anything of the other on any page", async () => {
    const f = await twoBoards();
    await signIn(f);
    expect(await expectNothingOfOther(f, () => GovernancePage())).toContain("Home meeting");
    expect(await expectNothingOfOther(f, () => FinancesPage())).toContain("Home figure");
    await expectNothingOfOther(f, () => WeightsPage());
    for (const page of [() => MeetingPage(withId(f.other.closed.id)), () => MeetingPage(withId(f.other.open.id)), () => MotionPage(withId(f.other.motion.id))]) await expect(page()).rejects.toMatchObject(NOT_FOUND);
  });

  it("adds a line to its own building, whatever building the request names", async () => {
    const f = await twoBoards();
    await signIn(f);
    expect((await addFigure(request("POST", { ...LINE, buildingId: f.other.building.id }))).status).toBe(201);
    expect((await prisma.financialFigure.findFirstOrThrow({ where: { name: "Mine" } })).buildingId).toBe(f.home.building.id);
  });

  it("who is on the management side of another building reads that one as management", async () => {
    const f = await twoBoards();
    const admin = await createAdminWithRole(await createRole({ name: "Home board" }), f.home.building.id);
    await signInAsAdmin(await giveRole(admin, f.other.building.id, "mgmt_rep"), f.other.building.id);
    await expect(MeetingPage(withId(f.other.closed.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(FinancesPage()).rejects.toMatchObject(NOT_FOUND);
    expect((await enterWeights(request("PUT", { weights: [{ unitId: f.other.unit.id, weight: "1" }] }))).status).toBe(403);
  });
});

describe.each(CALLERS)("the board of another building, for $who", ({ caller }) => {
  const NOT_THEIRS: Attempt["status"] = { unit: 401, tenantRep: 403, mgmtRep: 403, systemAdmin: 403 };
  it.each(ROUTES.slice(0, 4))("is out of reach of %s", async (name, ask) => {
    await expectOutOfReach(await twoBoards(), caller, { attempt: name, request: (f) => ask(f as Fixture), status: NOT_THEIRS });
  });

  it("has no pages", async () => {
    const f = await twoBoards();
    await f.signInAs[caller]();
    for (const page of [() => MeetingPage(withId(f.other.closed.id)), () => MeetingPage(withId(f.other.open.id)), () => MotionPage(withId(f.other.motion.id))]) await expect(page()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, () => GovernancePage())).toContain("Home meeting");
  });
});
