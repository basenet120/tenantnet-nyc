import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as closeRoute } from "@/app/api/admin/governance/motions/[id]/close/route";
import { POST as openRoute } from "@/app/api/admin/governance/motions/[id]/open/route";
import { DELETE as removeDraft, PUT as changeDraft } from "@/app/api/admin/governance/motions/[id]/route";
import { POST as writeDraft } from "@/app/api/admin/governance/motions/route";
import { PUT as changeRules } from "@/app/api/admin/governance/rules/route";
import { POST as voteRoute } from "@/app/api/governance/motions/[id]/vote/route";
import MotionPage from "@/app/governance/motions/[id]/page";
import { getSession, type SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { castVote, closeMotion } from "@/lib/motions";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { castDirectly, createDraft, createMeeting, createOpenMotion, setMode } from "./helpers/governance";
import { elementsNamed, pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// A motion from draft to result: who may vote is frozen when it opens, a unit votes once,
// closing counts every vote that was accepted, and an anonymous vote is stored nowhere next
// to the unit that cast it. Who sees which motion is in b8-rules.test.ts.

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const open = (id: string) => openRoute(request("POST"), withId(id));
const close = (id: string) => closeRoute(request("POST"), withId(id));
const vote = (id: string, choice: unknown) => voteRoute(request("POST", { choice }), withId(id));
const motionRow = (id: string) => prisma.motion.findUniqueOrThrow({ where: { id } });
const votesOn = (motionId: string) => prisma.motionVote.count({ where: { seat: { motionId } } });
const motionPage = (id: string) => MotionPage(withId(id));

/** An association with registered units 1A to 1D, a unit nobody has registered, and its tenant rep signed in. */
async function association() {
  const building = await createBuilding({ name: "Home House" });
  await setMode(building.id, "association");
  const units = [];
  for (const label of ["1A", "1B", "1C", "1D"]) units.push(await createUnit(building.id, { label }));
  const empty = await createUnit(building.id, { label: "2E", isRegistered: false });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const asRep = () => signInAsAdmin(tenantRep);
  await asRep();
  return { building, units, empty, tenantRep, asRep, voters: units.map((unit) => ({ unit })) };
}

type Association = Awaited<ReturnType<typeof association>>;
const actedBy = (a: Association) => ({ buildingId: a.building.id, actorRole: "tenant_rep", actorId: a.tenantRep.id });

/** Rotates a unit's code and registers it again, as far as a vote is concerned: another account on the same row. */
const nextHousehold = (unit: { id: string; qrTokenCreatedAt: Date }) =>
  prisma.unit.update({ where: { id: unit.id }, data: { qrTokenCreatedAt: new Date(Math.max(Date.now(), unit.qrTokenCreatedAt.getTime() + 1)) } });

describe("a draft", () => {
  it("is written, changed and removed without an entry in the admin log", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building);

    const written = await writeDraft(request("POST", { title: " Hire a lawyer ", body: "For the case.", anonymous: false, meetingId: meeting.id }));
    expect(written.status).toBe(201);
    const { id } = (await written.json()) as { id: string };
    expect(await motionRow(id)).toMatchObject({ title: "Hire a lawyer", body: "For the case.", anonymous: false, meetingId: meeting.id, mode: "association", status: "draft", openedAt: null });

    expect((await changeDraft(request("PUT", { title: "Hire two", anonymous: true }), withId(id))).status).toBe(200);
    expect(await motionRow(id)).toMatchObject({ title: "Hire two", body: "", anonymous: true, meetingId: null });

    expect((await removeDraft(request("DELETE"), withId(id))).status).toBe(200);
    expect(await prisma.motion.count()).toBe(0);
    expect(await auditEntries()).toEqual([]);
  });

  it.each([
    ["no title", { anonymous: false }],
    ["an empty title", { title: "  ", anonymous: false }],
    ["a title that is not text", { title: 7, anonymous: false }],
    ["a title that is too long", { title: "x".repeat(201), anonymous: false }],
    ["a NUL character", { title: "Hire\0", anonymous: false }],
    ["a text that is too long", { title: "Hire", body: "x".repeat(10_001), anonymous: false }],
    ["no kind of vote", { title: "Hire" }],
    ["a kind of vote in words", { title: "Hire", anonymous: "true" }],
    ["a meeting that is not an id", { title: "Hire", anonymous: false, meetingId: 7 }],
    ["nothing", undefined],
    ["a list", []],
  ])("is refused with %s", async (_, body) => {
    await association();
    const before = await everyRow();
    expect((await writeDraft(request("POST", body))).status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("opening a motion", () => {
  it("freezes the registered units with their accounts, and the rules, and records it", async () => {
    const a = await association();
    await setMode(a.building.id, "association", { quorumPercent: 60, majorityRule: "two_thirds" });
    const draft = await createDraft(a.building);

    expect((await open(draft.id)).status).toBe(200);

    expect(await motionRow(draft.id)).toMatchObject({ status: "open", quorumPercent: 60, majorityRule: "two_thirds", eligibleUnits: 4, openedByRole: "tenant_rep", outcome: null, yesUnits: null });
    expect((await motionRow(draft.id)).eligibleWeight?.toString()).toBe("4");
    const seats = await prisma.motionSeat.findMany({ where: { motionId: draft.id }, orderBy: { unitLabel: "asc" } });
    expect(seats.map((seat) => [seat.unitId, seat.unitLabel, seat.accountSince, seat.weight.toString()])).toEqual(a.units.map((unit) => [unit.id, unit.label, unit.qrTokenCreatedAt, "1"]));
    expect(await prisma.motionTally.count()).toBe(0);
    expect(await auditEntries()).toEqual([auditEntry({ ...actedBy(a), kind: "motion_opened", subjectId: draft.id, details: { type: { code: "vote_roll_call" }, units: "4" } })]);
  });

  it("is refused when no unit is registered, and leaves the draft a draft", async () => {
    const building = await createBuilding();
    await setMode(building.id, "association");
    await createUnit(building.id, { isRegistered: false });
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    const draft = await createDraft(building);
    const before = await everyRow();

    expect((await open(draft.id)).status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("happens once, even when it is asked for twice at the same moment", async () => {
    const a = await association();
    const draft = await createDraft(a.building);

    const answers = await Promise.all([open(draft.id), open(draft.id)]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(await prisma.motionSeat.count()).toBe(4);
    expect(await auditEntries()).toHaveLength(1);
  });

  it("leaves nothing to change: not the text, not the kind of vote, not the motion itself", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    const before = await everyRow();

    expect((await changeDraft(request("PUT", { title: "Another", anonymous: true }), withId(motion.id))).status).toBe(409);
    expect((await removeDraft(request("DELETE"), withId(motion.id))).status).toBe(409);
    expect((await open(motion.id)).status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("holds against what the building changes afterwards: its rules, a unit that registers, a rotated door code", async () => {
    const a = await association();
    const draft = await createDraft(a.building);
    await open(draft.id);
    await signInAsUnit(a.units[0]);
    await vote(draft.id, "yes");
    await signInAsUnit(a.units[1]);
    await vote(draft.id, "no");

    // Two of four is a quorum at 50 percent and none at 100; one to one is a tie whatever the majority.
    await a.asRep();
    expect((await changeRules(request("PUT", { quorumPercent: 100, majorityRule: "three_quarters" }))).status).toBe(200);
    await prisma.unit.update({ where: { id: a.empty.id }, data: { isRegistered: true } });
    await nextHousehold(a.units[1]);
    await prisma.unit.update({ where: { id: a.units[2].id }, data: { isRegistered: false } });

    expect(await (await close(draft.id)).json()).toEqual({ outcome: "failed" });
    expect(await motionRow(draft.id)).toMatchObject({ quorumPercent: 50, majorityRule: "more_than_half", eligibleUnits: 4, yesUnits: 1, noUnits: 1, outcome: "failed" });
  });
});

describe("voting", () => {
  it("is for a unit on the list, once, and is not recorded in the admin log", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await signInAsUnit(a.units[0]);

    expect((await vote(motion.id, "yes")).status).toBe(201);
    for (const again of ["yes", "no"]) expect((await vote(motion.id, again)).status).toBe(409);

    const votes = await prisma.motionVote.findMany({ include: { seat: true } });
    expect(votes.map((one) => [one.seat.unitId, one.choice])).toEqual([[a.units[0].id, "yes"]]);
    expect(await auditEntries()).toEqual([]);
  });

  it.each([false, true])("counts one of two votes that arrive at the same moment (anonymous: %s)", async (anonymous) => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters, { anonymous });
    await signInAsUnit(a.units[0]);

    const answers = await Promise.all([vote(motion.id, "yes"), vote(motion.id, "no"), vote(motion.id, "yes")]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409]);
    expect(await votesOn(motion.id)).toBe(1);
    if (anonymous) {
      const tally = await prisma.motionTally.findUniqueOrThrow({ where: { motionId: motion.id } });
      expect(tally.yes + tally.no + tally.abstain).toBe(1);
    }
  });

  it("is refused by the database itself for a second vote in the same seat", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await castDirectly(motion.id, a.units[0], "yes");
    await expect(castDirectly(motion.id, a.units[0], "no")).rejects.toMatchObject({ code: "P2002" });
  });

  it("is refused to a unit that registered after the motion opened, and to a household that came after the one on the list", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await prisma.unit.update({ where: { id: a.empty.id }, data: { isRegistered: true } });
    await nextHousehold(a.units[0]);
    const before = await everyRow();

    for (const unit of [a.empty, a.units[0]]) {
      await signInAsUnit(unit);
      expect((await vote(motion.id, "yes")).status).toBe(403);
    }
    expect(rowsChanged(before, await everyRow()).filter(({ table }) => table !== "sessions")).toEqual([]);
  });

  it("is refused to every admin, whatever it holds", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    expect((await vote(motion.id, "yes")).status).toBe(403);
    await signInAsAdmin(await createAdmin("system_admin", null), a.building.id);
    expect((await vote(motion.id, "yes")).status).toBe(403);
    expect(await votesOn(motion.id)).toBe(0);
  });

  it("answers a unit about a draft as about a motion that does not exist, and refuses one that is closed", async () => {
    const a = await association();
    const draft = await createDraft(a.building);
    const motion = await createOpenMotion(a.building, a.voters);
    await close(motion.id);
    await signInAsUnit(a.units[0]);

    const [onDraft, onNothing] = [await vote(draft.id, "yes"), await vote("no-such-motion", "yes")];
    expect([onDraft.status, onNothing.status]).toEqual([404, 404]);
    expect(await onDraft.text()).toBe(await onNothing.text());
    expect((await vote("nul\0", "yes")).status).toBe(404);
    expect((await vote(motion.id, "yes")).status).toBe(409);
  });

  it.each(["maybe", "YES", "", null, undefined, 1, ["yes"], { yes: true }, "constructor"])("takes yes, no or abstain, and not %j", async (choice) => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await signInAsUnit(a.units[0]);
    expect((await vote(motion.id, choice)).status).toBe(400);
    expect(await votesOn(motion.id)).toBe(0);
  });
});

describe("closing a motion", () => {
  it("counts the votes, says what they decided and records only that", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await castDirectly(motion.id, a.units[0], "yes");
    await castDirectly(motion.id, a.units[1], "yes");
    await castDirectly(motion.id, a.units[2], "no");
    await castDirectly(motion.id, a.units[3], "abstain");

    expect(await (await close(motion.id)).json()).toEqual({ outcome: "passed" });

    expect(await motionRow(motion.id)).toMatchObject({ status: "closed", outcome: "passed", yesUnits: 2, noUnits: 1, abstainUnits: 1, closedByRole: "tenant_rep" });
    expect(await auditEntries()).toEqual([auditEntry({ ...actedBy(a), kind: "motion_closed", subjectId: motion.id, details: { outcome: { code: "outcome_passed" } } })]);
  });

  it.each([
    ["exactly half of the units, for and against alike", { yes: 1, no: 1 }, "failed"],
    ["fewer than half", { yes: 1 }, "no_quorum"],
    ["nobody", {}, "no_quorum"],
    ["half, all abstaining", { abstain: 2 }, "failed"],
    ["half, one of them abstaining", { yes: 1, abstain: 1 }, "passed"],
  ] as const)("with votes from %s", async (_, votes, outcome) => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    const choices = Object.entries(votes).flatMap(([choice, times]) => Array(times).fill(choice) as ("yes" | "no" | "abstain")[]);
    for (const [index, choice] of choices.entries()) await castDirectly(motion.id, a.units[index], choice);

    expect(await (await close(motion.id)).json()).toEqual({ outcome });
  });

  it("happens once, and never to a draft", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    const answers = await Promise.all([close(motion.id), close(motion.id)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect((await close((await createDraft(a.building)).id)).status).toBe(409);
    expect(await auditEntries()).toHaveLength(1);
  });

  it.each([false, true])("loses no vote it accepted and accepts none it does not count, when they arrive together (anonymous: %s)", async (anonymous) => {
    const a = await association();
    for (let round = 0; round < 6; round++) {
      const motion = await createOpenMotion(a.building, a.voters, { anonymous });
      // The two functions behind the routes, each with its own session: the tests' cookie jar holds one at a time.
      const tasks: (() => Promise<unknown>)[] = [];
      for (const unit of a.units) {
        await signInAsUnit(unit);
        const session = (await getSession()) as Extract<SessionData, { type: "unit" }>;
        tasks.push(() => castVote(session, motion.id, "yes"));
      }
      await a.asRep();
      const session = (await getSession()) as Extract<SessionData, { type: "admin" }>;
      tasks.splice(round % 5, 0, () => closeMotion(session, a.building.id, motion.id));
      const answers = await Promise.all(tasks.map((task) => task()));

      const accepted = answers.filter((answer) => answer === "voted").length;
      const row = await motionRow(motion.id);
      expect(row.status).toBe("closed");
      expect(row.yesUnits).toBe(accepted);
      expect(await votesOn(motion.id)).toBe(accepted);
      expect(answers.filter((answer) => answer === "not_open")).toHaveLength(4 - accepted);
    }
  });

  it("waits for a vote that is being cast, and counts it", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    const seat = await prisma.motionSeat.findFirstOrThrow({ where: { motionId: motion.id } });
    let closing: Promise<Response> | undefined;

    // A vote as the route casts it: the motion's row taken for sharing, then the vote.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "motions" WHERE "id" = ${motion.id} FOR SHARE`;
      closing = close(motion.id);
      expect(await settled(closing)).toBe(false);
      await tx.motionVote.create({ data: { seatId: seat.id, choice: "yes" } });
    });

    expect((await closing)?.status).toBe(200);
    expect(await motionRow(motion.id)).toMatchObject({ yesUnits: 1 });
  });

  it("makes a vote that arrives while it counts wait, and then refuses it", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await signInAsUnit(a.units[0]);
    let voting: Promise<Response> | undefined;

    // A motion as the route closes it: its row taken alone, the count, then the result.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "motions" WHERE "id" = ${motion.id} FOR UPDATE`;
      voting = vote(motion.id, "yes");
      expect(await settled(voting)).toBe(false);
      await tx.motion.update({ where: { id: motion.id }, data: { status: "closed", closedAt: new Date(), outcome: "no_quorum", yesUnits: 0, noUnits: 0, abstainUnits: 0 } });
    });

    expect((await voting)?.status).toBe(409);
    expect(await votesOn(motion.id)).toBe(0);
  });

  it("does not happen when the count and the number of votes disagree, or when its entry cannot be written", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters, { anonymous: true });
    // What no route does: a count raised with no vote behind it.
    await prisma.motionTally.update({ where: { motionId: motion.id }, data: { yes: 3 } });
    await expect(close(motion.id)).rejects.toThrow("does not match");
    expect(await motionRow(motion.id)).toMatchObject({ status: "open", outcome: null });

    await prisma.motionTally.update({ where: { motionId: motion.id }, data: { yes: 0 } });
    await refuseAuditEntries();
    try {
      const before = await everyRow();
      await expect(close(motion.id)).rejects.toThrow();
      expect(rowsChanged(before, await everyRow())).toEqual([]);
      const draft = await createDraft(a.building);
      const withDraft = await everyRow();
      await expect(open(draft.id)).rejects.toThrow();
      expect(rowsChanged(withDraft, await everyRow())).toEqual([]);
    } finally {
      await acceptAuditEntries();
    }
  });
});

/** Whether a request has been answered after a moment that is long for one that waits for nothing. */
const settled = (answer: Promise<unknown>) => Promise.race([answer.then(() => true, () => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 400))]);

describe("an anonymous vote", () => {
  beforeEach(() => {
    for (const method of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  /** What casting `choice` changed, with the ids that are new each time left out. */
  async function traceOf(a: Association, choice: string) {
    const motion = await createOpenMotion(a.building, a.voters, { anonymous: true });
    await signInAsUnit(a.units[0]);
    const before = await everyRow();
    const answer = await vote(motion.id, choice);
    const changes = rowsChanged(before, await everyRow());
    const page = pageText(await motionPage(motion.id)).replaceAll(motion.openedAt!.toISOString(), "then");
    return { status: answer.status, answer: await answer.text(), changes, page, motion };
  }

  it("leaves a row that says the unit voted, one number raised, and nothing that joins the two", async () => {
    const a = await association();
    const { changes, motion } = await traceOf(a, "no");
    const seat = await prisma.motionSeat.findFirstOrThrow({ where: { motionId: motion.id, unitId: a.units[0].id } });

    const added = changes.filter(({ table }) => table === "motion_votes");
    expect(added).toEqual([{ table: "motion_votes", change: "added", row: { id: expect.any(String), seat_id: seat.id, choice: null } }]);
    const counted = changes.filter(({ table }) => table !== "motion_votes");
    expect(counted).toEqual([{ table: "motion_tallies", change: "changed", row: { id: expect.any(String), motion_id: motion.id, yes: 0, no: 1, abstain: 0 } }]);
    // Neither row says when, in which order, or names the other.
    const text = JSON.stringify(counted);
    for (const id of [seat.id, a.units[0].id, String(added[0].row.id)]) expect(text).not.toContain(id);
  });

  it("is answered, shown and logged the same whatever the choice was", async () => {
    const a = await association();
    const traces = [await traceOf(a, "yes"), await traceOf(a, "no"), await traceOf(a, "abstain")];

    for (const trace of traces) {
      expect(trace.status).toBe(201);
      expect(trace.answer).toBe(traces[0].answer);
      expect(trace.page).toBe(traces[0].page);
      expect(trace.page).toContain("Your unit has voted.");
    }
    expect(await auditEntries()).toEqual([]);
    for (const method of ["log", "info", "warn", "error", "debug"] as const) expect(console[method]).not.toHaveBeenCalled();
  });

  it("says nothing of the choice in the error when it cannot be stored", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters, { anonymous: true });
    await prisma.motionTally.deleteMany();
    await signInAsUnit(a.units[0]);

    const error = await vote(motion.id, "abstain").then(
      () => null,
      (thrown: unknown) => thrown as Error,
    );

    expect(error).toBeInstanceOf(Error);
    expect(`${error?.message} ${error?.stack} ${String(error?.cause)} ${JSON.stringify(error)}`).not.toMatch(/abstain/);
    expect(await votesOn(motion.id)).toBe(0);
  });

  it("shows nobody a count before the motion is closed: only how many have voted", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters, { anonymous: true });
    const read = vi.spyOn(prisma.motionTally, "findUnique");
    for (const [unit, choice] of [[a.units[0], "yes"], [a.units[1], "no"], [a.units[2], "no"]] as const) {
      await signInAsUnit(unit);
      await vote(motion.id, choice);
    }

    const systemAdmin = await createAdmin("system_admin", null);
    for (const signIn of [a.asRep, () => signInAsAdmin(systemAdmin, a.building.id), () => signInAsUnit(a.units[3])]) {
      await signIn();
      const text = pageText(await motionPage(motion.id));
      expect(text).toContain("Units that have voted: 3 of 4 on the list.");
      expect(text).not.toContain("Result");
      // Not even which units voted.
      for (const unit of a.units) expect(text).not.toContain(unit.label);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("is counted when the motion is closed, and the running count is deleted", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters, { anonymous: true });
    for (const [unit, choice] of [[a.units[0], "yes"], [a.units[1], "yes"], [a.units[2], "abstain"]] as const) {
      await signInAsUnit(unit);
      await vote(motion.id, choice);
    }
    await a.asRep();

    expect(await (await close(motion.id)).json()).toEqual({ outcome: "passed" });

    const row = await motionRow(motion.id);
    expect(row).toMatchObject({ yesUnits: 2, noUnits: 0, abstainUnits: 1 });
    expect([row.yesWeight, row.noWeight, row.abstainWeight].map(String)).toEqual(["2", "0", "1"]);
    expect(await prisma.motionTally.count()).toBe(0);
    const text = pageText(await motionPage(motion.id));
    for (const unit of a.units) expect(text).not.toContain(unit.label);
  });

  it("is refused by the database if anyone writes a choice beside the seat, and a roll call if it has none", async () => {
    const a = await association();
    const secret = await createOpenMotion(a.building, a.voters, { anonymous: true });
    const seat = await prisma.motionSeat.findFirstOrThrow({ where: { motionId: secret.id } });
    await expect(prisma.motionVote.create({ data: { seatId: seat.id, choice: "yes" } })).rejects.toThrow(/never does/);

    const rollCall = await createOpenMotion(a.building, a.voters);
    const other = await prisma.motionSeat.findFirstOrThrow({ where: { motionId: rollCall.id } });
    await expect(prisma.motionVote.create({ data: { seatId: other.id } })).rejects.toThrow(/never does/);
  });
});

describe("a roll call", () => {
  it("shows who has voted while it is open, and how once it is closed", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await castDirectly(motion.id, a.units[0], "yes");
    await castDirectly(motion.id, a.units[1], "no");
    const roll = (page: unknown) => {
      const text = pageText(page);
      return { "1A": text.includes("1A"), "1B": text.includes("1B"), "1C": text.includes("1C"), result: text.includes("The motion did not pass.") };
    };

    await signInAsUnit(a.units[2]);
    const whileOpen = await motionPage(motion.id);
    expect(roll(whileOpen)).toEqual({ "1A": true, "1B": true, "1C": false, result: false });
    expect(pageText(whileOpen)).toContain("Has voted");
    expect(pageText(whileOpen)).not.toMatch(/Your unit voted|\bNo\b/);
    // How the others voted has not even left the database.
    const read = vi.spyOn(prisma.motionVote, "findMany");
    await motionPage(motion.id);
    expect(JSON.stringify(await read.mock.results[0].value)).not.toMatch(/yes|"no"/);
    read.mockRestore();

    await signInAsUnit(a.units[1]);
    expect(pageText(await motionPage(motion.id))).toContain("Your unit voted: No.");

    await a.asRep();
    await close(motion.id);
    await signInAsUnit(a.units[2]);
    const closed = await motionPage(motion.id);
    expect(roll(closed)).toEqual({ "1A": true, "1B": true, "1C": false, result: true });
    expect(pageText(closed)).toMatch(/ 1A [^ ]+ [^ ]+ Yes/);
    expect(pageText(closed)).toMatch(/ 1B [^ ]+ [^ ]+ No/);
  });

  it("tells the household that came after a voter no more than it tells the building", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await castDirectly(motion.id, a.units[0], "no");
    await nextHousehold(a.units[0]);

    await signInAsUnit(a.units[0]);
    const page = await motionPage(motion.id);
    expect(pageText(page)).toContain("was not on the list of voters");
    expect(pageText(page)).not.toContain("Your unit voted");
    expect(elementsNamed(page, "VoteForm")).toEqual([]);
  });
});

describe("the database keeps what was voted, whoever writes to it", () => {
  it("refuses to change or delete a closed motion, its list and its votes", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    await castDirectly(motion.id, a.units[0], "yes");
    await close(motion.id);
    const before = await everyRow();
    const seat = await prisma.motionSeat.findFirstOrThrow({ where: { motionId: motion.id, unitLabel: "1B" } });

    await expect(prisma.motion.update({ where: { id: motion.id }, data: { title: "Other" } })).rejects.toThrow(/record/);
    await expect(prisma.motion.update({ where: { id: motion.id }, data: { status: "open" } })).rejects.toThrow(/record/);
    await expect(prisma.motion.update({ where: { id: motion.id }, data: { yesUnits: 9 } })).rejects.toThrow(/record/);
    await expect(prisma.motion.delete({ where: { id: motion.id } })).rejects.toThrow(/record/);
    await expect(prisma.motionSeat.deleteMany()).rejects.toThrow(/fixed/);
    await expect(prisma.motionSeat.updateMany({ data: { weight: 9 } })).rejects.toThrow(/fixed/);
    await expect(prisma.motionVote.deleteMany()).rejects.toThrow(/taken back/);
    await expect(prisma.motionVote.updateMany({ data: { choice: "no" } })).rejects.toThrow(/taken back/);
    await expect(prisma.motionVote.create({ data: { seatId: seat.id, choice: "yes" } })).rejects.toThrow(/while the motion is open/);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("refuses to change what an open motion says, who may vote on it, or to skip a step", async () => {
    const a = await association();
    const motion = await createOpenMotion(a.building, a.voters);
    const draft = await createDraft(a.building);
    const seat = { unitId: a.empty.id, unitLabel: "2E", accountSince: a.empty.qrTokenCreatedAt, weight: 1 };

    for (const data of [{ title: "Other" }, { body: "Other" }, { anonymous: true }, { quorumPercent: 10 }, { eligibleUnits: 1 }, { majorityRule: "two_thirds" as const }]) {
      await expect(prisma.motion.update({ where: { id: motion.id }, data })).rejects.toThrow(/only closed/);
    }
    await expect(prisma.motion.update({ where: { id: motion.id }, data: { status: "draft" } })).rejects.toThrow(/from draft to open/);
    await expect(prisma.motion.update({ where: { id: draft.id }, data: { status: "closed" } })).rejects.toThrow(/from draft to open/);
    await expect(prisma.motion.delete({ where: { id: motion.id } })).rejects.toThrow(/record/);
    await expect(prisma.motionSeat.create({ data: { motionId: motion.id, ...seat } })).rejects.toThrow(/fixed/);
  });

  it("lets a deleted building take its records with it, and a deleted unit leave them", async () => {
    const a = await association();
    const meeting = await createMeeting(a.building, { minutes: ["Original", "Correction"] });
    const motion = await createOpenMotion(a.building, a.voters, { meetingId: meeting.id });
    await castDirectly(motion.id, a.units[0], "yes");
    await close(motion.id);

    await prisma.unit.delete({ where: { id: a.units[0].id } });
    expect(await votesOn(motion.id)).toBe(1);

    await prisma.building.delete({ where: { id: a.building.id } });
    expect([await prisma.motion.count(), await prisma.motionSeat.count(), await prisma.motionVote.count(), await prisma.meeting.count(), await prisma.meetingMinutes.count()]).toEqual([0, 0, 0, 0, 0]);
  });
});
