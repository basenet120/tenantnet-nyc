import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DELETE as removeFigure, PUT as changeFigure } from "@/app/api/admin/governance/figures/[id]/route";
import { POST as addFigure } from "@/app/api/admin/governance/figures/route";
import FinancesPage from "@/app/governance/finances/page";
import { prisma } from "@/lib/db";
import { centsAsTyped, dollars, totalOf, typedCents } from "@/lib/figures";
import { GOVERNANCE_LIMITS } from "@/lib/governance-limits";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit } from "./helpers/factories";
import { createFigure, setMode } from "./helpers/governance";
import { NOT_FOUND, elementsNamed, pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// The figures a board types in: money in whole cents, for the tenant side and never for
// property management.

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => apiRequest("/api/x", { method, body });
const LINE = { kind: "expense", year: 2027, name: "Boiler", planned: "12,000.50", actual: "" };

async function board() {
  const building = await createBuilding();
  await setMode(building.id, "condo");
  const unit = await createUnit(building.id);
  const member = await createAdminWithRole(await createRole({ name: "Board Member", permissions: ["board"] }), building.id);
  await signInAsAdmin(member);
  return { building, unit, member };
}

describe("money", () => {
  it.each([["0", 0], ["5", 500], ["5.1", 510], ["5.01", 501], ["0.29", 29], ["1.15", 115], ["$1,234,567.89", 123456789], [" 12 ", 1200], ["1000000000", 100_000_000_000]])("%s is %i cents", (typed, cents) => {
    expect(typedCents(typed)).toBe(BigInt(cents));
  });

  it.each(["-1", "1.234", "1,23", "12,3456", ".5", "1e3", "abc", "1000000000.01", "99999999999", 5, true, [], {}])("%s is refused", (typed) => {
    expect(() => typedCents(typed)).toThrow();
  });

  it("nothing typed is no amount, and an amount is typed again as it was", () => {
    for (const empty of ["", null, undefined]) expect(typedCents(empty)).toBeNull();
    for (const text of ["0.05", "0.50", "1234.50", "1000000000.00"]) expect(centsAsTyped(typedCents(text))).toBe(text);
    expect(centsAsTyped(null)).toBe("");
  });

  it("is added and shown without a floating-point number", () => {
    const line = (plannedCents: number | null) => ({ plannedCents: plannedCents === null ? null : BigInt(plannedCents), actualCents: null });
    expect(totalOf([line(10), line(20), line(null)])).toEqual({ plannedCents: BigInt(30), actualCents: null });
    expect(dollars(BigInt("9007199254740993"), "en")).toBe("$90,071,992,547,409.93");
    expect(dollars(BigInt(5), "en")).toBe("$0.05");
  });
});

describe("a line", () => {
  it("is added, changed and removed, and the log names the year and nothing that was typed", async () => {
    const s = await board();
    const added = await addFigure(request("POST", LINE));
    expect(added.status).toBe(201);
    const { id } = (await added.json()) as { id: string };
    expect(await prisma.financialFigure.findUnique({ where: { id } })).toMatchObject({ kind: "expense", year: 2027, name: "Boiler", plannedCents: BigInt(1_200_050), actualCents: null, updatedByRole: "Board Member" });
    expect((await changeFigure(request("PUT", LINE), withId(id))).status).toBe(200); // as it was
    expect((await changeFigure(request("PUT", { ...LINE, actual: "11999.99" }), withId(id))).status).toBe(200);
    expect((await removeFigure(request("DELETE"), withId(id))).status).toBe(200);
    expect((await removeFigure(request("DELETE"), withId(id))).status).toBe(404);
    expect(await prisma.financialFigure.count()).toBe(0);
    expect(await auditEntries()).toEqual(["figure_added", "figure_changed", "figure_removed"].map((kind) => auditEntry({ buildingId: s.building.id, kind, subjectId: id, actorRole: "Board Member", actorId: s.member.id, details: { year: "2027" } })));
  });

  it.each([
    ["no kind", { kind: undefined }],
    ["a kind that is none", { kind: "loan" }],
    ["a year out of range", { year: 1999 }],
    ["a year that is text", { year: "2027" }],
    ["half a year", { year: 2027.5 }],
    ["no name", { name: " " }],
    ["a name that is too long", { name: "x".repeat(101) }],
    ["a NUL character", { name: "Boi\0ler" }],
    ["no amount", { planned: "", actual: "" }],
    ["a negative amount", { planned: "-5" }],
  ])("is refused with %s", async (_, fields) => {
    const s = await board();
    const line = await createFigure(s.building);
    const before = await everyRow();
    expect((await addFigure(request("POST", { ...LINE, ...fields }))).status).toBe(400);
    expect((await changeFigure(request("PUT", { ...LINE, ...fields }), withId(line.id))).status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is one of a limited number", async () => {
    const s = await board();
    await prisma.financialFigure.createMany({ data: Array.from({ length: GOVERNANCE_LIMITS.figuresPerBuilding - 1 }, (_, n) => ({ buildingId: s.building.id, kind: "income" as const, year: 2027, name: `Line ${n}`, plannedCents: BigInt(1), updatedByRole: "Board Member" })) });
    const answers = await Promise.all([addFigure(request("POST", LINE)), addFigure(request("POST", LINE))]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
  });

  describe("when its entry cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);
    it("is as it was", async () => {
      const s = await board();
      const line = await createFigure(s.building);
      const before = await everyRow();
      for (const act of [() => addFigure(request("POST", LINE)), () => changeFigure(request("PUT", LINE), withId(line.id)), () => removeFigure(request("DELETE"), withId(line.id))]) await expect(act()).rejects.toThrow();
      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });
});

describe("the page", () => {
  it("shows units and the tenant side the lines, their totals, and when and by which role each was changed", async () => {
    const s = await board();
    await createFigure(s.building, { name: "Fees", plannedCents: BigInt(150_000), actualCents: BigInt(140_025) });
    await createFigure(s.building, { name: "Laundry", plannedCents: BigInt(5_050) });
    await createFigure(s.building, { name: "Older", year: 2026 });
    for (const signIn of [() => signInAsUnit(s.unit), async () => signInAsAdmin(await createAdmin("tenant_rep", s.building.id))]) {
      await signIn();
      const page = await FinancesPage();
      const text = pageText(page);
      for (const told of ["typed in by the building's board", "Fees", "$1,500.00", "$1,400.25", "$1,550.50", "Older", "by: Board Member"]) expect(text).toContain(told);
      expect(text.indexOf("Fees")).toBeLessThan(text.indexOf("Older"));
      expect(elementsNamed(page, "FigureForm")).toEqual([]);
    }
    await signInAsAdmin(s.member);
    expect(elementsNamed(await FinancesPage(), "FigureForm")).toHaveLength(4);
  });

  it("does not exist for management, nor in an association", async () => {
    const s = await board();
    await createFigure(s.building);
    await signInAsAdmin(await createAdmin("mgmt_rep", s.building.id));
    await expect(FinancesPage()).rejects.toMatchObject(NOT_FOUND);
    await setMode(s.building.id, "association");
    await signInAsAdmin(s.member);
    await expect(FinancesPage()).rejects.toMatchObject(NOT_FOUND);
    expect((await addFigure(request("POST", LINE))).status).toBe(404);
  });
});
