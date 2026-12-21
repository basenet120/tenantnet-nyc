import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as listRoles, POST as defineRole } from "@/app/api/admin/system/roles/route";
import { DELETE as deleteRole, PUT as changeRole } from "@/app/api/admin/system/roles/[id]/route";
import { getSession } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { PERMISSIONS, can, permissionsFor, type Permission } from "@/lib/permissions";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { requestCookies } from "./helpers/cookies";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Who defines roles, and what a role may be. Only a system admin creates, changes or removes
// one; a role is on one side of a building for good; a role on the management side holds
// nothing that reaches what tenants keep from management, whoever asks and however.

const ALL = Object.keys(PERMISSIONS) as Permission[];
const TENANT_ONLY = permissionsFor("tenant").filter((permission) => !permissionsFor("management").includes(permission));
const SYSTEM_ONLY = ALL.filter((permission) => !permissionsFor("tenant").includes(permission));

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const define = (body: unknown) => defineRole(apiRequest("/api/admin/system/roles", { body }));
const change = (id: string, body: unknown) => changeRole(apiRequest(`/api/admin/system/roles/${id}`, { method: "PUT", body }), withId(id));
const remove = (id: string) => deleteRole(apiRequest(`/api/admin/system/roles/${id}`, { method: "DELETE" }), withId(id));
const roles = () => prisma.role.findMany({ orderBy: { name: "asc" }, select: { name: true, side: true, permissions: true } });

async function asSystemAdmin(buildingId: string | null = null) {
  const admin = await createAdmin("system_admin", null);
  await signInAsAdmin(admin, buildingId);
  return admin;
}

describe("POST /api/admin/system/roles", () => {
  it("lets a system admin define a role on the tenant side", async () => {
    const admin = await asSystemAdmin();

    const response = await define({ name: " Building Secretary ", side: "tenant", permissions: ["post", "comment", "post"] });

    expect(response.status).toBe(201);
    // In the order of the list, each once.
    expect(await roles()).toEqual([{ name: "Building Secretary", side: "tenant", permissions: ["comment", "post"] }]);
    const { id } = await prisma.role.findFirstOrThrow();
    expect(await response.json()).toEqual({ id, name: "Building Secretary", side: "tenant", permissions: ["comment", "post"] });
    // What a system admin does to a role belongs to no building.
    const by = { buildingId: null, actorRole: "system_admin", actorId: admin.id, subjectId: id };
    expect(await auditEntries()).toEqual([
      auditEntry({ ...by, kind: "role_defined", details: { role: "Building Secretary", side: { code: "side_tenant" } } }),
      auditEntry({ ...by, kind: "role_permission_added", details: { role: "Building Secretary", permission: { code: "permission_comment" } } }),
      auditEntry({ ...by, kind: "role_permission_added", details: { role: "Building Secretary", permission: { code: "permission_post" } } }),
    ]);
  });

  it("lets a system admin define a role on the management side that comments, or one that only reads", async () => {
    await asSystemAdmin();

    expect((await define({ name: "Property Manager", side: "management", permissions: ["comment"] })).status).toBe(201);
    expect((await define({ name: "Read-only manager", side: "management", permissions: [] })).status).toBe(201);

    expect(await roles()).toEqual([
      { name: "Property Manager", side: "management", permissions: ["comment"] },
      { name: "Read-only manager", side: "management", permissions: [] },
    ]);
  });

  describe("the wall", () => {
    it.each(TENANT_ONLY)("refuses a role on the management side that holds %s", async (permission) => {
      await asSystemAdmin();
      const before = await everyRow();

      const response = await define({ name: "Friendly Manager", side: "management", permissions: ["comment", permission] });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/management side/);
      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });

    it.each(SYSTEM_ONLY)("refuses a role on either side that holds %s, which is the system admin's alone", async (permission) => {
      await asSystemAdmin();
      const before = await everyRow();

      for (const side of ["tenant", "management"]) {
        const response = await define({ name: "Second System", side, permissions: [permission] });
        expect(response.status).toBe(400);
      }

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });

    it.each([
      ["no side", undefined],
      ["both sides", "both"],
      ["a side in capitals", "Tenant"],
      ["a list of sides", ["tenant", "management"]],
      ["the system", "system"],
    ])("refuses a role with %s", async (_, side) => {
      await asSystemAdmin();

      expect((await define({ name: "Sideless Role", side, permissions: [] })).status).toBe(400);
      expect(await roles()).toEqual([]);
    });
  });

  it.each([
    ["text that is no permission", ["comment", "read everything"]],
    ["a wildcard", ["*"]],
    ["a permission in capitals", ["Comment"]],
    ["a permission that is not text", ["comment", 7]],
    ["permissions that are not a list", "comment"],
    ["permissions as an object", { comment: true }],
    ["no permissions at all", undefined],
  ])("grants nothing for free text: refuses %s", async (_, permissions) => {
    await asSystemAdmin();
    const before = await everyRow();

    const response = await define({ name: "Loose Role", side: "tenant", permissions });

    expect(response.status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it.each([
    ["no name", undefined],
    ["an empty name", "  "],
    ["a name like a code", "treasurer"],
    ["the key of a built-in role", "tenant_rep"],
    ["the name of a built-in role", "Tenant Rep"],
    ["the name of a built-in role in other letter case", "management REP"],
    ["a name of 61 characters", `S${"e".repeat(60)}`],
    ["a name with a line break", "Secretary\nSystem Admin"],
    ["a name that is not text", { name: "Secretary" }],
  ])("refuses %s", async (_, name) => {
    await asSystemAdmin();

    expect((await define({ name, side: "tenant", permissions: [] })).status).toBe(400);
    expect(await roles()).toEqual([]);
  });

  it("refuses a name another role has, whatever the letter case", async () => {
    await asSystemAdmin();
    await createRole({ name: "Building Secretary" });
    const before = await everyRow();

    for (const name of ["Building Secretary", "building secretary", " BUILDING SECRETARY "]) {
      expect((await define({ name, side: "management", permissions: [] })).status).toBe(409);
    }

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("answers a body that is not JSON, or not an object, with 400", async () => {
    await asSystemAdmin();

    expect((await defineRole(apiRequest("/api/admin/system/roles", { method: "POST", headers: { "content-type": "application/json" } }))).status).toBe(400);
    expect((await define(["Secretary"])).status).toBe(400);
    expect((await define("Secretary")).status).toBe(400);
  });
});

describe("who defines roles", () => {
  const signIns = {
    anonymous: async () => undefined,
    "a unit": async (buildingId: string) => void (await signInAsUnit(await createUnit(buildingId))),
    "the tenant rep": async (buildingId: string) => void (await signInAsAdmin(await createAdmin("tenant_rep", buildingId))),
    "a management rep": async (buildingId: string) => void (await signInAsAdmin(await createAdmin("mgmt_rep", buildingId))),
    "an admin with every permission a building has": async (buildingId: string) => void (await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Everything Here" }), buildingId))),
  };

  it.each(Object.keys(signIns) as (keyof typeof signIns)[])("is nobody but a system admin: %s is refused every one of the four routes", async (who) => {
    const building = await createBuilding();
    const role = await createRole({ name: "Building Secretary", permissions: ["comment"] });
    await signIns[who](building.id);
    const before = await everyRow();

    expect((await listRoles()).status).toBe(401);
    expect((await define({ name: "Their Own Role", side: "tenant", permissions: permissionsFor("tenant") })).status).toBe(401);
    expect((await change(role.id, { permissions: permissionsFor("tenant") })).status).toBe(401);
    expect((await remove(role.id)).status).toBe(401);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is a system admin whichever building it has entered, or none", async () => {
    const building = await createBuilding();
    await asSystemAdmin(building.id);

    expect((await define({ name: "Building Secretary", side: "tenant", permissions: [] })).status).toBe(201);
  });
});

describe("GET /api/admin/system/roles", () => {
  it("lists the built-in roles, the defined ones with who holds them, and what each side may hold", async () => {
    await asSystemAdmin();
    const [first, second] = [await createBuilding(), await createBuilding()];
    const secretary = await createRole({ name: "Building Secretary", permissions: ["comment", "post"] });
    const manager = await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] });
    await createAdminWithRole(secretary, first.id);
    await createAdminWithRole(secretary, first.id);
    await createAdminWithRole(secretary, second.id);

    const response = await listRoles();

    expect(response.status).toBe(200);
    const listed = await response.json();
    expect(listed.roles).toEqual([
      { id: secretary.id, name: "Building Secretary", side: "tenant", permissions: ["comment", "post"], admins: 3, buildings: 2 },
      { id: manager.id, name: "Property Manager", side: "management", permissions: ["comment"], admins: 0, buildings: 0 },
    ]);
    expect(listed.builtIn.map((role: { key: string; side: string }) => [role.key, role.side])).toEqual([
      ["system_admin", "tenant"],
      ["tenant_rep", "tenant"],
      ["mgmt_rep", "management"],
    ]);
    expect(listed.builtIn[2].permissions).toEqual(["comment"]);
    expect(listed.mayHold).toEqual({ tenant: permissionsFor("tenant"), management: ["comment"] });
  });
});

describe("PUT /api/admin/system/roles/[id]", () => {
  it("renames a role and changes what it holds, and says so in the log of no building and of each building where it is held", async () => {
    const admin = await asSystemAdmin();
    const [held, alsoHeld, notHeld] = [await createBuilding(), await createBuilding(), await createBuilding()];
    const role = await createRole({ name: "Building Secretary", permissions: ["comment", "post"] });
    await createAdminWithRole(role, held.id);
    await createAdminWithRole(role, held.id);
    await createAdminWithRole(role, alsoHeld.id);

    const response = await change(role.id, { name: "Recording Secretary", permissions: ["comment", "moderate"] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: role.id, name: "Recording Secretary", side: "tenant", permissions: ["comment", "moderate"] });
    expect(await roles()).toEqual([{ name: "Recording Secretary", side: "tenant", permissions: ["comment", "moderate"] }]);

    const entries = await auditEntries();
    const changes = [
      { kind: "role_renamed", details: { from: "Building Secretary", to: "Recording Secretary" } },
      { kind: "role_permission_added", details: { role: "Recording Secretary", permission: { code: "permission_moderate" } } },
      { kind: "role_permission_removed", details: { role: "Recording Secretary", permission: { code: "permission_post" } } },
    ];
    const by = { actorRole: "system_admin", actorId: admin.id, subjectId: role.id };
    const inOrder = <Entry extends { kind: string }>(list: Entry[]) => [...list].sort((a, b) => a.kind.localeCompare(b.kind));
    // Whoever holds the role in a building was given something, or lost it: that building's tenants are told.
    for (const buildingId of [null, held.id, alsoHeld.id]) {
      const there = entries.filter((entry) => entry.buildingId === buildingId);
      expect(inOrder(there)).toEqual(inOrder(changes).map((entry) => auditEntry({ ...by, buildingId, ...entry })));
    }
    expect(entries.filter((entry) => entry.buildingId === notHeld.id)).toEqual([]);
    expect(entries).toHaveLength(9);
  });

  it("takes effect at once for whoever holds the role, signed in or not", async () => {
    const building = await createBuilding();
    const role = await createRole({ name: "Building Secretary", permissions: ["comment"] });
    const holder = await createAdminWithRole(role, building.id);
    await signInAsAdmin(holder);
    const session = async () => (await getSession()) as Parameters<typeof can>[0];
    expect(can(await session(), "moderate")).toBe(false);
    const holderToken = (await prisma.session.findFirstOrThrow({ where: { adminId: holder.id } })).token;

    await asSystemAdmin();
    await change(role.id, { permissions: ["comment", "moderate"] });

    // The holder's own session, as it was: the role is read again for every request.
    requestCookies.set(COOKIE_NAME, holderToken);
    expect(can(await session(), "moderate")).toBe(true);
  });

  it("changes nothing and records nothing when the role is saved as it is", async () => {
    await asSystemAdmin();
    const role = await createRole({ name: "Building Secretary", permissions: ["comment", "post"] });
    const before = await everyRow();

    const response = await change(role.id, { name: "Building Secretary", permissions: ["post", "comment"] });

    expect(response.status).toBe(200);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  describe("the wall", () => {
    it.each(["tenant", "management"] as const)("never moves a role to the other side: a role defined on the %s side stays there", async (side) => {
      await asSystemAdmin();
      const role = await createRole({ name: "Fixed Role", side, permissions: ["comment"] });
      const other = side === "tenant" ? "management" : "tenant";
      const before = await everyRow();

      const response = await change(role.id, { side: other });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/side/);
      expect(rowsChanged(before, await everyRow())).toEqual([]);
      // With something else to change as well: nothing of the request is done.
      expect((await change(role.id, { side: other, name: "Moved Role" })).status).toBe(400);
      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });

    it.each(TENANT_ONLY)("refuses to give a role on the management side %s", async (permission) => {
      await asSystemAdmin();
      const role = await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] });
      const before = await everyRow();

      const response = await change(role.id, { permissions: ["comment", permission] });

      expect(response.status).toBe(400);
      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });

    it.each(SYSTEM_ONLY)("refuses to give any role %s", async (permission) => {
      await asSystemAdmin();
      const role = await createRole({ name: "Building Secretary", permissions: ["comment"] });

      expect((await change(role.id, { permissions: ["comment", permission] })).status).toBe(400);
      expect((await roles())[0].permissions).toEqual(["comment"]);
    });
  });

  it("refuses to take the permission to give roles from the only ones who hold it in a building", async () => {
    await asSystemAdmin();
    const [stranded, covered] = [await createBuilding(), await createBuilding()];
    const chair = await createRole({ name: "Building Chair", permissions: ["comment", "assign_roles"] });
    // In one building the chair is the only one who gives roles; in the other there is a tenant rep as well.
    await createAdminWithRole(chair, stranded.id);
    await createAdminWithRole(chair, covered.id);
    await createAdmin("tenant_rep", covered.id);
    await createAdmin("mgmt_rep", stranded.id);
    const before = await everyRow();

    const response = await change(chair.id, { permissions: ["comment"] });

    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/nobody/);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    // Once that building has someone else who can, the same change goes through.
    await createAdmin("tenant_rep", stranded.id);
    expect((await change(chair.id, { permissions: ["comment"] })).status).toBe(200);
  });

  it.each([
    ["a name another role has", { name: "property manager" }, 409],
    ["a name like a code", { name: "secretary" }, 400],
    ["text that is no permission", { permissions: ["comment", "everything"] }, 400],
    ["permissions that are not a list", { permissions: "comment" }, 400],
    ["nothing to change", {}, 400],
    ["a body that is not an object", ["comment"], 400],
  ])("refuses %s", async (_, body, status) => {
    await asSystemAdmin();
    const role = await createRole({ name: "Building Secretary", permissions: ["comment"] });
    await createRole({ name: "Property Manager", side: "management", permissions: [] });
    const before = await everyRow();

    expect((await change(role.id, body)).status).toBe(status);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it.each([
    ["a role that does not exist", "00000000-0000-4000-8000-000000000000"],
    ["the key of a built-in role", "tenant_rep"],
    ["the system admin's own role", "system_admin"],
    ["an id with a NUL character", "role\0"],
  ])("finds nothing to change for %s: the built-in roles are not rows, and cannot be edited", async (_, id) => {
    await asSystemAdmin();
    const before = await everyRow();

    expect((await change(id, { permissions: [] })).status).toBe(404);
    expect((await remove(id)).status).toBe(404);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("DELETE /api/admin/system/roles/[id]", () => {
  it("removes a role nobody holds, and records it", async () => {
    const admin = await asSystemAdmin();
    const role = await createRole({ name: "Building Secretary" });

    const response = await remove(role.id);

    expect(response.status).toBe(200);
    expect(await roles()).toEqual([]);
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_deleted", buildingId: null, actorRole: "system_admin", actorId: admin.id, subjectId: role.id, details: { role: "Building Secretary" } }),
    ]);
  });

  it("does not remove a role that is in use", async () => {
    await asSystemAdmin();
    const building = await createBuilding();
    const role = await createRole({ name: "Building Secretary" });
    const holder = await createAdminWithRole(role, building.id);
    const before = await everyRow();

    const response = await remove(role.id);

    expect(response.status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    // Taken away from the one who held it, it can go.
    await prisma.adminMembership.deleteMany({ where: { adminId: holder.id } });
    expect((await remove(role.id)).status).toBe(200);
  });
});

describe("a role and its entries in the audit log", () => {
  beforeEach(refuseAuditEntries);
  afterEach(acceptAuditEntries);

  it("are one: a role is not defined, changed or removed when the entry cannot be written", async () => {
    await asSystemAdmin();
    const role = await createRole({ name: "Building Secretary", permissions: ["comment"] });
    const before = await everyRow();

    await expect(define({ name: "Another Role", side: "tenant", permissions: [] })).rejects.toThrow();
    await expect(change(role.id, { permissions: ["comment", "post"] })).rejects.toThrow();
    await expect(remove(role.id)).rejects.toThrow();

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("what the database itself refuses of a role", () => {
  const insert = (name: string, side: string, permissions: string[]) =>
    prisma.$executeRawUnsafe(`INSERT INTO roles (id, name, side, permissions, updated_at) VALUES (gen_random_uuid()::text, $1, $2::"RoleSide", $3::text[], now())`, name, side, permissions);

  it.each(TENANT_ONLY)("a role on the management side that holds %s, whoever writes the row", async (permission) => {
    await expect(insert("Friendly Manager", "management", ["comment", permission])).rejects.toThrow(/roles_management_side/);
    // The same through the application's own client, and by changing a row that was allowed.
    await expect(prisma.role.create({ data: { name: "Friendly Manager", side: "management", permissions: [permission] } })).rejects.toThrow();
    const allowed = await prisma.role.create({ data: { name: "Property Manager", side: "management", permissions: ["comment"] } });
    await expect(prisma.role.update({ where: { id: allowed.id }, data: { permissions: ["comment", permission] } })).rejects.toThrow();

    expect(await roles()).toEqual([{ name: "Property Manager", side: "management", permissions: ["comment"] }]);
  });

  it("a permission it does not know on the management side, until a migration allows it there", async () => {
    await expect(insert("Friendly Manager", "management", ["sign_documents"])).rejects.toThrow(/roles_management_side/);
  });

  it("a change of side, in either direction", async () => {
    const tenant = await prisma.role.create({ data: { name: "Building Secretary", side: "tenant", permissions: ["comment"] } });
    const management = await prisma.role.create({ data: { name: "Property Manager", side: "management", permissions: ["comment"] } });

    await expect(prisma.role.update({ where: { id: tenant.id }, data: { side: "management" } })).rejects.toThrow(/stays on the side/);
    await expect(prisma.role.update({ where: { id: management.id }, data: { side: "tenant" } })).rejects.toThrow(/stays on the side/);
    await expect(prisma.$executeRawUnsafe(`UPDATE roles SET side = 'tenant'`)).rejects.toThrow(/stays on the side/);

    expect((await prisma.role.findMany({ orderBy: { name: "asc" } })).map((role) => role.side)).toEqual(["tenant", "management"]);
  });

  it("a name that could be read as a code, so that a record never confuses a defined role with a built-in one", async () => {
    for (const name of ["tenant_rep", "mgmt_rep", "system_admin", "treasurer", ""]) {
      await expect(insert(name, "tenant", [])).rejects.toThrow(/roles_name_not_a_code/);
    }
  });

  it("a membership that names no role, two roles, or a built-in role the database does not know", async () => {
    const building = await createBuilding();
    const admin = await prisma.admin.create({ data: { email: "someone@example.test", passwordHash: "not-a-hash" } });
    const role = await createRole();
    const membership = { adminId: admin.id, buildingId: building.id };

    await expect(prisma.adminMembership.create({ data: membership })).rejects.toThrow();
    await expect(prisma.adminMembership.create({ data: { ...membership, builtIn: "tenant_rep", roleId: role.id } })).rejects.toThrow();
    await expect(prisma.adminMembership.create({ data: { ...membership, builtIn: "system_admin" } })).rejects.toThrow();
    await expect(prisma.adminMembership.create({ data: { ...membership, builtIn: "board_member" } })).rejects.toThrow();

    expect(await prisma.adminMembership.count()).toBe(0);
  });

  it("deleting a role somebody holds, and a second role for one account in one building", async () => {
    const building = await createBuilding();
    const role = await createRole();
    const holder = await createAdminWithRole(role, building.id);

    await expect(prisma.role.delete({ where: { id: role.id } })).rejects.toThrow();
    await expect(prisma.adminMembership.create({ data: { adminId: holder.id, buildingId: building.id, builtIn: "mgmt_rep" } })).rejects.toThrow();

    expect(await prisma.role.count()).toBe(1);
    expect(await prisma.adminMembership.count()).toBe(1);
  });
});
