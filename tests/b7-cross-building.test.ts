import { beforeEach, describe, expect, it, vi } from "vitest";

// The routes here leave work for after the response (the email that tells of a role).
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

import BuildingAdminsPage from "@/app/admin/admins/page";
import RolesPage from "@/app/admin/system/roles/page";
import { GET as listBuildings } from "@/app/api/admin/buildings/route";
import { GET as listMembers, POST as addMember } from "@/app/api/admin/members/route";
import { DELETE as removeMember, PATCH as changeMember } from "@/app/api/admin/members/[id]/route";
import { POST as switchBuilding } from "@/app/api/admin/system/switch-building/route";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { forgetAfterResponse } from "./helpers/after-response";
import { BUILDING_ACCOUNTS, CALLERS, changesMadeBy, expectNothingOfOther, expectOutOfReach, fromOther, twoBuildings, type Attempt, type Fixture } from "./helpers/cross-building";
import { createRole } from "./helpers/factories";
import { NOT_FOUND, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";

// What phase B7 added, asked about another building's rows: the admin accounts of a
// building and the role each has there, and the way from one building to another.

beforeEach(forgetAfterResponse);

const withId = (id: string) => ({ params: Promise.resolve({ id }) });

/** The two buildings, with the roles the other building's admins have there: rows of this phase's own table. */
async function fixture() {
  const f = await twoBuildings();
  const memberships = await prisma.adminMembership.findMany({ where: { buildingId: f.other.building.id }, orderBy: { createdAt: "asc" }, select: { id: true } });
  f.other.ids.push(...memberships.map((membership) => membership.id));
  return { ...f, otherMemberships: memberships.map((membership) => membership.id) };
}

type B7Fixture = Awaited<ReturnType<typeof fixture>>;

// Who is refused how. A unit has no admin session; a management rep gives no roles; the
// others are told the account does not exist.
const BY_ASSIGNERS = { unit: 401, tenantRep: 404, mgmtRep: 403, systemAdmin: 404 };

const ATTEMPTS: Attempt[] = [0, 1].flatMap((n) => [
  {
    attempt: `PATCH /api/admin/members/[id] on the role of its admin ${n + 1}`,
    request: (f: Fixture) => changeMember(apiRequest("/api/admin/members/x", { method: "PATCH", body: { role: "mgmt_rep" } }), withId((f as B7Fixture).otherMemberships[n])),
    status: BY_ASSIGNERS,
  },
  {
    attempt: `DELETE /api/admin/members/[id] on the role of its admin ${n + 1}`,
    request: (f: Fixture) => removeMember(apiRequest("/api/admin/members/x", { method: "DELETE" }), withId((f as B7Fixture).otherMemberships[n])),
    status: BY_ASSIGNERS,
  },
]);

describe.each(CALLERS)("the rows of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("are out of reach of $attempt", async (attempt) => {
    const f = await fixture();
    await expectOutOfReach(f, caller, attempt);
  });

  it("are not in the list of a building's admins", async () => {
    const f = await fixture();
    await f.signInAs[caller]();

    const response = await listMembers();

    expect(response.status).toBe({ unit: 401, tenantRep: 200, mgmtRep: 403, systemAdmin: 200 }[caller]);
    expect(fromOther(await response.text(), f)).toEqual([]);
  });

  it("get no admin by a building named in the body of POST /api/admin/members: the role is given at home", async () => {
    const f = await fixture();
    await f.signInAs[caller]();
    const role = await createRole({ name: "Helper", permissions: ["comment"] });
    const smuggled = { buildingId: f.other.building.id, building_id: f.other.building.id, building: f.other.building.id };

    const { response, changes } = await changesMadeBy(() => addMember(apiRequest("/api/admin/members", { body: { email: "newcomer@example.test", role: role.id, ...smuggled } })));

    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(await prisma.adminMembership.count({ where: { buildingId: f.other.building.id } })).toBe(2);
    if (caller === "tenantRep" || caller === "systemAdmin") {
      expect(response.status).toBe(200);
      expect(await prisma.adminMembership.findMany({ where: { admin: { email: "newcomer@example.test" } }, select: { buildingId: true } })).toEqual([{ buildingId: f.home.building.id }]);
      expect(changes.filter((change) => change.table === "audit_log").map((change) => change.row.building_id)).toEqual([f.home.building.id]);
    } else {
      expect(response.status).toBe({ unit: 401, mgmtRep: 403 }[caller]);
      expect(changes).toEqual([]);
    }
  });

  it("are neither read nor shown by the page of a building's admins", async () => {
    const f = await fixture();
    await f.signInAs[caller]();

    if (caller === "unit") await expect(BuildingAdminsPage()).rejects.toMatchObject(redirectTo("/admin/login"));
    else if (caller === "mgmtRep") await expect(BuildingAdminsPage()).rejects.toMatchObject(NOT_FOUND);
    else {
      const text = await expectNothingOfOther(f, () => BuildingAdminsPage());
      // Its own building's admins are there: an empty page would pass as well.
      expect(text).toContain("tenant_rep-");
    }
  });
});

describe.each(BUILDING_ACCOUNTS)("another building, for $who", ({ caller }) => {
  it("is not somewhere its session can be put", async () => {
    const f = await fixture();
    await f.signInAs[caller]();
    const before = await getSession();

    const { response, changes } = await changesMadeBy(() => switchBuilding(apiRequest("/api/admin/system/switch-building", { body: { buildingId: f.other.building.id } })));

    expect(response.status).toBe(401);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes).toEqual([]);
    expect(await getSession()).toEqual(before);
  });

  it("is not among the buildings it can go to", async () => {
    const f = await fixture();
    await f.signInAs[caller]();

    const response = await listBuildings();

    expect(response.status).toBe(caller === "unit" ? 401 : 200);
    const answer = await response.text();
    expect(fromOther(answer, f)).toEqual([]);
    // Its own building is there: an empty list would pass as well.
    if (caller !== "unit") expect(answer).toContain(f.home.building.id);
  });

  it("and the page where roles are defined is closed", async () => {
    const f = await fixture();
    await f.signInAs[caller]();

    await expect(RolesPage()).rejects.toMatchObject(redirectTo("/admin/login"));
  });
});

describe("the page where roles are defined", () => {
  it("is for a system admin, whichever building it has entered: roles belong to no building", async () => {
    const f = await fixture();
    await createRole({ name: "Building Secretary", permissions: ["comment", "post"] });
    await f.signInAs.systemAdmin();

    const page = await RolesPage();

    expect(JSON.stringify(page)).toContain("Building Secretary");
  });
});
