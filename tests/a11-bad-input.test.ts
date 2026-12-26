import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as inviteMgmt } from "@/app/api/admin/invite-mgmt/route";
import { POST as addSection, PUT as changeSection } from "@/app/api/admin/sections/route";
import { POST as lookupBbl } from "@/app/api/admin/system/lookup-bbl/route";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { PATCH as markSignup } from "@/app/api/admin/system/signups/route";
import { POST as switchBuilding } from "@/app/api/admin/system/switch-building/route";
import { prisma } from "@/lib/db";
import { cheapPasswordHashing } from "./helpers/accounts";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createSection } from "./helpers/factories";
import { signInAsAdmin } from "./helpers/session";

// The admin routes that were written first took a request's body as it came: one that was
// not JSON, or held a number where text belongs, went on to the database and came back as a
// 500. Bad input is a 400, and changes nothing ("Input rules the routes share" in CLAUDE.md).

cheapPasswordHashing();

type Handler = (request: NextRequest) => Promise<Response>;
type Scene = Awaited<ReturnType<typeof scene>>;

async function scene() {
  const building = await createBuilding();
  const section = await createSection(building.id, { name: "Leaks", slug: "leaks" });
  const signup = await prisma.buildingSignup.create({ data: { address: "7 Signup Street", contactName: "A", contactEmail: "a@example.test" } });
  const rep = await createAdmin("tenant_rep", building.id);
  const system = await createAdmin("system_admin", null);
  return { building, section, signup, rep, system };
}

// What is wrong for any field that holds text, a flag or a whole number.
const NUL = "a\0b";
const NOT_TEXT = [5, true, {}, [], ["x"]];
const NOT_A_FLAG = ["true", 1, 0, null, {}, []];
const NOT_A_WHOLE_NUMBER = ["3", 1.5, 1e21, -1, 0, true, null, {}, [3], 2 ** 31];

const ROUTES: {
  route: string;
  handler: Handler;
  method: string;
  as: "rep" | "system";
  /** A body the route accepts, and what it answers then, if not 200. */
  body: (s: Scene) => Record<string, unknown>;
  accepted?: number;
  /** For each field, values that must be refused. */
  wrong: Record<string, unknown[]>;
  /** Fields the route refuses a body without. */
  required: string[];
}[] = [
  {
    route: "PUT /api/admin/sections",
    handler: changeSection,
    method: "PUT",
    as: "rep",
    body: (s) => ({ id: s.section.id, name: "Repairs", description: "What is broken", hasIssueTracking: true, sortOrder: 3 }),
    wrong: { id: [...NOT_TEXT, NUL, "", null], name: [...NOT_TEXT, NUL, "", " ", null], description: [...NOT_TEXT, NUL], hasIssueTracking: NOT_A_FLAG, sortOrder: NOT_A_WHOLE_NUMBER.filter((n) => n !== 0 && n !== -1) },
    required: ["id"],
  },
  {
    route: "POST /api/admin/sections",
    handler: addSection,
    method: "POST",
    as: "rep",
    body: () => ({ name: "Parking", slug: "parking", description: "Where to park", hasIssueTracking: false }),
    accepted: 201,
    wrong: { name: [...NOT_TEXT, NUL, "", " ", null], slug: [...NOT_TEXT, NUL, "", null], description: [...NOT_TEXT, NUL], hasIssueTracking: NOT_A_FLAG },
    required: ["name", "slug"],
  },
  {
    route: "PATCH /api/admin/system/signups",
    handler: markSignup,
    method: "PATCH",
    as: "system",
    body: (s) => ({ id: s.signup.id, status: "approved" }),
    wrong: { id: [...NOT_TEXT, NUL, "", null], status: [...NOT_TEXT, NUL, "", null, "no-such-status", "Approved"] },
    required: ["id", "status"],
  },
  {
    route: "POST /api/admin/system/lookup-bbl",
    handler: lookupBbl,
    method: "POST",
    as: "system",
    body: () => ({ address: "449 West 125th Street", borough: "manhattan" }),
    // The city's records are not asked here, and what stands in for them finds no such address.
    accepted: 404,
    wrong: { address: [...NOT_TEXT, "", null], borough: [...NOT_TEXT, "", null, "no-such-borough", "__proto__", "constructor"] },
    required: ["address", "borough"],
  },
  {
    route: "POST /api/admin/system/switch-building",
    handler: switchBuilding,
    method: "POST",
    as: "system",
    body: (s) => ({ buildingId: s.building.id }),
    wrong: { buildingId: [...NOT_TEXT, NUL, ""] },
    required: ["buildingId"],
  },
  {
    route: "POST /api/admin/system/onboard",
    handler: onboard,
    method: "POST",
    as: "system",
    body: () => ({
      name: "New House", address: "1 New Street", borough: "bronx", zip: "10451", block: "1", lot: "2", bin: "3", floors: 3, totalUnits: 6, yearBuilt: 1920,
      buildingType: "coop", amenities: ["laundry"], managementCompany: "Mgmt Co", managementPhone: "212-555-0100", managementEmail: "office@example.test",
      tenantRepName: "Rosa", tenantRepEmail: "newrep@example.test", tenantRepPassword: "a-long-password", unitPattern: "floor_letter",
    }),
    wrong: {
      name: [...NOT_TEXT, NUL],
      address: [...NOT_TEXT, NUL, "", null],
      borough: [...NOT_TEXT, "", null, "no-such-borough", "__proto__"],
      zip: [...NOT_TEXT, NUL, "", null],
      block: [...NOT_TEXT, NUL],
      lot: [...NOT_TEXT, NUL],
      bin: [...NOT_TEXT, NUL],
      floors: NOT_A_WHOLE_NUMBER,
      totalUnits: NOT_A_WHOLE_NUMBER,
      yearBuilt: NOT_A_WHOLE_NUMBER.filter((n) => n !== null && n !== 0),
      buildingType: [...NOT_TEXT, "no-such-type", "__proto__"],
      amenities: [5, true, {}, "laundry", [5], [null], [NUL], [["laundry"]]],
      managementCompany: [...NOT_TEXT, NUL],
      managementPhone: [...NOT_TEXT, NUL],
      managementEmail: [...NOT_TEXT, NUL],
      tenantRepName: [...NOT_TEXT, NUL],
      tenantRepEmail: [...NOT_TEXT, NUL, "", null],
      tenantRepPassword: [...NOT_TEXT, "", null],
      unitPattern: [...NOT_TEXT, "no-such-pattern"],
    },
    required: ["address", "borough", "zip", "floors", "totalUnits", "tenantRepEmail", "tenantRepPassword"],
  },
  {
    route: "POST /api/admin/invite-mgmt",
    handler: inviteMgmt,
    method: "POST",
    as: "rep",
    body: () => ({ email: "manager@example.test", name: "Morgan" }),
    wrong: { email: [...NOT_TEXT, NUL, "", null], name: [...NOT_TEXT, NUL] },
    required: ["email"],
  },
];

/** Bodies that are not an object of fields at all. */
const NOT_A_BODY = ["{", "", undefined, "null", "[]", '"text"', "5", "true"];

let requests = 0;
const request = (method: string, raw: string | undefined) =>
  new NextRequest("http://localhost:3000/api/admin", {
    method,
    headers: { "x-forwarded-for": `10.11.${(++requests >> 8) & 255}.${requests & 255}`, ...(raw !== undefined && { "content-type": "application/json" }) },
    body: raw,
  });

describe.each(ROUTES)("$route", ({ handler, method, as, body, accepted = 200, wrong, required }) => {
  let s: Scene;
  beforeEach(async () => {
    // The lookups of NYC Open Data: nothing leaves the machine, and nothing is found.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("[]", { headers: { "content-type": "application/json" } }));
    s = await scene();
    await signInAsAdmin(as === "rep" ? s.rep : s.system);
  });

  /** The status of a request that must be refused, once it is certain that it changed nothing. */
  async function refused(raw: string | undefined, what: string) {
    const before = await everyRow();
    let status: number | string;
    try {
      status = (await handler(request(method, raw))).status;
    } catch (error) {
      // A route that throws is a 500 on the site.
      status = `threw: ${String(error).replace(/\s+/g, " ").slice(0, 80)}`;
    }
    expect(rowsChanged(before, await everyRow()), what).toEqual([]);
    return status;
  }

  it("accepts a body that is as it should be", async () => {
    expect((await handler(request(method, JSON.stringify(body(s))))).status).toBe(accepted);
  });

  it("answers 400 for a body that is not JSON, or not an object", async () => {
    for (const raw of NOT_A_BODY) expect(await refused(raw, `body ${raw}`), `body ${raw}`).toBe(400);
  });

  it.each(required)("answers 400 for a body without %s", async (field) => {
    expect(await refused(JSON.stringify({ ...body(s), [field]: undefined }), `without ${field}`)).toBe(400);
  });

  it.each(Object.keys(wrong))("answers 400 for a %s of the wrong kind", async (field) => {
    for (const value of wrong[field]) {
      const what = `${field}: ${JSON.stringify(value)}`;
      expect(await refused(JSON.stringify({ ...body(s), [field]: value }), what), what).toBe(400);
    }
  });
});

describe("a signup request that is not there", () => {
  it("is not found, and nothing is recorded", async () => {
    const s = await scene();
    await signInAsAdmin(s.system);
    const before = await everyRow();

    const response = await markSignup(request("PATCH", JSON.stringify({ id: "no-such-request", status: "approved" })));

    expect(response.status).toBe(404);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});
