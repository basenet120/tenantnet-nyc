import { describe, expect, it } from "vitest";
import { PUT as enterWeights } from "@/app/api/admin/governance/weights/route";
import { POST as closeRoute } from "@/app/api/admin/governance/motions/[id]/close/route";
import { POST as openRoute } from "@/app/api/admin/governance/motions/[id]/open/route";
import { POST as voteRoute } from "@/app/api/governance/motions/[id]/vote/route";
import AuditLogPage from "@/app/audit-log/page";
import MotionPage from "@/app/governance/motions/[id]/page";
import WeightsPage from "@/app/governance/weights/page";
import type { Unit } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Choice } from "@/lib/governance-limits";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit } from "./helpers/factories";
import { createDraft, createWeight, setMode } from "./helpers/governance";
import { NOT_FOUND, elementsNamed, pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// What a unit's vote weighs where a board governs: shares or percent of the common
// interest, typed in by the board, frozen on a motion when it opens.

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const enter = (...weights: [Pick<Unit, "id">, unknown][]) => enterWeights(request("PUT", { weights: weights.map(([unit, weight]) => ({ unitId: unit.id, weight })) }));
const stored = async (unit: Pick<Unit, "id">) => {
  const row = await prisma.unitWeight.findUnique({ where: { unitId: unit.id } });
  return row && { shares: row.shares, percent: row.percent?.toString() ?? null };
};

async function board(mode: "coop" | "condo") {
  const building = await createBuilding();
  await setMode(building.id, mode);
  const [a, b, c] = [await createUnit(building.id, { label: "1A" }), await createUnit(building.id, { label: "1B" }), await createUnit(building.id, { label: "1C" })];
  const absent = await createUnit(building.id, { label: "2A", isRegistered: false });
  const role = await createRole({ name: "Board Member", permissions: ["board", "association"] });
  const member = await createAdminWithRole(role, building.id);
  await signInAsAdmin(member);
  return { building, a, b, c, absent, member };
}

describe("entering weights", () => {
  it("keeps whole shares in a co-op, and records each unit's change", async () => {
    const coop = await board("coop");
    expect((await enter([coop.a, "250"], [coop.absent, "1"])).status).toBe(200);
    expect([await stored(coop.a), await stored(coop.absent)]).toEqual([{ shares: 250, percent: null }, { shares: 1, percent: null }]);
    expect((await enter([coop.a, "250"])).status).toBe(200); // as it was
    expect((await enter([coop.a, ""])).status).toBe(200);
    expect(await stored(coop.a)).toEqual({ shares: null, percent: null });
    const entry = (unit: Unit, weight: unknown) =>
      auditEntry({ buildingId: coop.building.id, kind: "weight_changed", actorRole: "Board Member", actorId: coop.member.id, unitId: unit.id, subjectId: unit.id, restricted: true, details: { unit: { unit: unit.label }, weight } });
    const entries = await auditEntries();
    expect(entries).toHaveLength(3);
    expect(entries).toEqual(expect.arrayContaining([entry(coop.a, "250"), entry(coop.absent, "1"), entry(coop.a, { code: "weight_none" })]));
  });

  it("keeps percentages with four decimals in a condo", async () => {
    const condo = await board("condo");
    expect((await enter([condo.a, "2.5312"], [condo.b, "0.0001"], [condo.c, "7"])).status).toBe(200);
    expect([await stored(condo.a), await stored(condo.b), await stored(condo.c)].map((row) => row?.percent)).toEqual(["2.5312", "0.0001", "7"]);
  });

  it.each([
    ["coop", ["0", "-1", "1.5", "10000001", "1e3", " 5", "abc", 5, true, undefined, {}]],
    ["condo", ["0", "0.0000", "-1", "100.0001", "1000", "1.23456", ".5", "1,5", "1e1", 5, undefined, []]],
  ] as const)("takes nothing else in a %s", async (mode, values) => {
    const s = await board(mode);
    const before = await everyRow();
    for (const value of values) expect((await enter([s.a, value])).status, String(value)).toBe(400);
    for (const body of [{}, { weights: [] }, { weights: "1A" }, { weights: [null] }, { weights: [{ unitId: "nul\0", weight: "1" }] }]) expect((await enterWeights(request("PUT", body))).status).toBe(400);
    expect((await enter([s.a, "1"], [s.a, "2"])).status).toBe(400);
    expect((await enter([s.a, "1"], [{ id: "nobody" }, "2"])).status).toBe(404);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("never lets the percentages pass 100 together, in one request or in two at once", async () => {
    const s = await board("condo");
    const before = await everyRow();
    expect((await enter([s.a, "60"], [s.b, "40.0001"])).status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    const answers = await Promise.all([enter([s.a, "60"]), enter([s.b, "60"])]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const [other, left] = (await stored(s.a)) ? [s.b, "40"] : [s.a, "40"];
    expect((await enter([other, left])).status).toBe(200);
  });

  it("is held to its bounds by the database too", async () => {
    const s = await board("coop");
    await expect(createWeight(s.a, { shares: 0 })).rejects.toThrow(/unit_weights_shares/);
    await expect(createWeight(s.a, { percent: "0" })).rejects.toThrow(/unit_weights_percent/);
    await expect(createWeight(s.a, { percent: "100.0001" })).rejects.toThrow(/unit_weights_percent/);
  });

  it("does not exist in an association", async () => {
    const s = await board("coop");
    await setMode(s.building.id, "association");
    expect((await enter([s.a, "250"])).status).toBe(404);
    await expect(WeightsPage()).rejects.toMatchObject(NOT_FOUND);
  });

  it("is undone when its entry cannot be written", async () => {
    const s = await board("coop");
    const before = await everyRow();
    await refuseAuditEntries();
    try {
      await expect(enter([s.a, "250"])).rejects.toThrow();
    } finally {
      await acceptAuditEntries();
    }
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("tells the building that a weight changed, and how much only to that unit and to who reads every detail", async () => {
    const s = await board("coop");
    await enter([s.a, "257"]);
    const log = async () => pageText(await AuditLogPage({ searchParams: Promise.resolve({}) }));
    await signInAsUnit(s.b);
    expect(await log()).toContain("Changed what a unit's vote weighs");
    expect(await log()).not.toContain("257");
    await signInAsUnit(s.a);
    expect(await log()).toContain("257");
  });
});

describe("the page of weights", () => {
  it("shows a board member every unit, the total entered next to what could vote now, and who is left out", async () => {
    const s = await board("coop");
    await enter([s.a, "250"], [s.absent, "100"]);
    const page = await WeightsPage();
    expect(elementsNamed(page, "WeightsForm")).toEqual([
      expect.objectContaining({ mode: "coop", units: [["1A", "250"], ["1B", ""], ["1C", ""], ["2A", "100"]].map(([label, weight]) => expect.objectContaining({ label, weight })) }),
    ]);
    const [totals] = elementsNamed(page, "WeightTotals") as { entered: bigint; voting: bigint; unweighed: string[] }[];
    expect([totals.entered, totals.voting, totals.unweighed]).toEqual([BigInt(3_500_000), BigInt(2_500_000), ["1B", "1C"]]);
  });

  it("is for nobody else", async () => {
    const s = await board("coop");
    const without = await createAdmin("tenant_rep", s.building.id);
    for (const signIn of [() => signInAsUnit(s.a), () => signInAsAdmin(without)]) {
      await signIn();
      await expect(WeightsPage()).rejects.toMatchObject(NOT_FOUND);
    }
  });
});

describe("a vote by weight", () => {
  async function decided(s: Awaited<ReturnType<typeof board>>, votes: [Unit, Choice][], between: () => Promise<unknown> = async () => undefined) {
    const motion = await createDraft(s.building);
    await signInAsAdmin(s.member);
    expect((await openRoute(request("POST"), withId(motion.id))).status).toBe(200);
    for (const [unit, choice] of votes) {
      await signInAsUnit(unit);
      expect((await voteRoute(request("POST", { choice }), withId(motion.id))).status).toBe(201);
    }
    await signInAsAdmin(s.member);
    await between();
    expect((await closeRoute(request("POST"), withId(motion.id))).status).toBe(200);
    return prisma.motion.findUniqueOrThrow({ where: { id: motion.id } });
  }

  it("goes by shares and not by the number of units", async () => {
    const s = await board("coop");
    await enter([s.a, "500"], [s.b, "200"], [s.c, "299"]);
    const motion = await decided(s, [[s.a, "yes"], [s.b, "no"], [s.c, "no"]]);
    expect(motion).toMatchObject({ outcome: "passed", eligibleUnits: 3, yesUnits: 1, noUnits: 2 });
    expect([motion.eligibleWeight, motion.yesWeight, motion.noWeight].map(String)).toEqual(["999", "500", "499"]);
  });

  it("is exact at half: of the quorum, which is reached, and of the votes, which is a tie", async () => {
    const s = await board("condo");
    await enter([s.a, "33.3333"], [s.b, "33.3334"], [s.c, "33.3333"]);
    // 33.3333 of 100 is short of a quorum, by any number of decimals.
    expect((await decided(s, [[s.a, "yes"]])).outcome).toBe("no_quorum");
    await enter([s.a, "25.0001"], [s.b, "24.9999"], [s.c, "50"]);
    expect((await decided(s, [[s.c, "yes"]])).outcome).toBe("passed");
    expect((await decided(s, [[s.a, "yes"], [s.b, "yes"], [s.c, "no"]])).outcome).toBe("failed");
    await enter([s.a, "25.0002"], [s.b, "24.9999"], [s.c, "49.9999"]);
    expect((await decided(s, [[s.a, "yes"], [s.b, "yes"], [s.c, "no"]])).outcome).toBe("passed");
  });

  it("freezes the weights when the motion opens: changing or removing one moves nothing", async () => {
    const s = await board("coop");
    await enter([s.a, "500"], [s.b, "200"], [s.c, "299"]);
    const motion = await decided(s, [[s.a, "yes"], [s.b, "no"], [s.c, "no"]], async () => {
      expect((await enter([s.a, "1"], [s.b, "9000"], [s.c, ""])).status).toBe(200);
    });
    expect([motion.outcome, String(motion.yesWeight), String(motion.eligibleWeight)]).toEqual(["passed", "500", "999"]);
  });

  it("leaves out a unit with no weight, and says so before the motion is opened", async () => {
    const s = await board("coop");
    await enter([s.a, "500"], [s.b, "200"]);
    const motion = await createDraft(s.building);
    const [totals] = elementsNamed(await MotionPage(withId(motion.id)), "WeightTotals") as { unweighed: string[] }[];
    expect(totals.unweighed).toEqual(["1C", "2A"]);
    expect((await openRoute(request("POST"), withId(motion.id))).status).toBe(200);
    expect(await prisma.motionSeat.count({ where: { motionId: motion.id } })).toBe(2);
    await signInAsUnit(s.c);
    expect((await voteRoute(request("POST", { choice: "yes" }), withId(motion.id))).status).toBe(403);
    await signInAsUnit(s.a);
    expect(elementsNamed(await MotionPage(withId(motion.id)), "VoteForm")).toEqual([expect.objectContaining({ note: expect.stringContaining("Your unit's vote weighs 500 shares.") })]);
  });

  it("is not opened when no unit has a weight", async () => {
    const s = await board("condo");
    expect((await openRoute(request("POST"), withId((await createDraft(s.building)).id))).status).toBe(409);
  });

  it("does not read a co-op's shares as a condo's percentages, or the other way round", async () => {
    const s = await board("coop");
    await enter([s.a, "50"]);
    await setMode(s.building.id, "condo");
    expect((await openRoute(request("POST"), withId((await createDraft(s.building)).id))).status).toBe(409);
    expect((await enter([s.a, "3.5"])).status).toBe(200);
    expect(await stored(s.a)).toEqual({ shares: 50, percent: "3.5" });
  });

  it("is anonymous only where all who may vote weigh the same: unequal weights would tell who voted how", async () => {
    const s = await board("coop");
    await enter([s.a, "500"], [s.b, "200"]);
    const motion = await createDraft(s.building, { anonymous: true });
    const before = await everyRow();
    const refused = await openRoute(request("POST"), withId(motion.id));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/unequal weights/);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    await enter([s.a, "200"]);
    expect((await openRoute(request("POST"), withId(motion.id))).status).toBe(200);
    for (const unit of [s.a, s.b]) {
      await signInAsUnit(unit);
      expect((await voteRoute(request("POST", { choice: "yes" }), withId(motion.id))).status).toBe(201);
    }
    await signInAsAdmin(s.member);
    expect((await closeRoute(request("POST"), withId(motion.id))).status).toBe(200);
    const closed = await prisma.motion.findUniqueOrThrow({ where: { id: motion.id } });
    expect([closed.outcome, closed.yesUnits, String(closed.yesWeight)]).toEqual(["passed", 2, "400"]);
  });
});
