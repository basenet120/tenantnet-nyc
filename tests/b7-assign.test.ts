import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The three emails a new role can send are replaced, so what each would carry can be read here.
const mail = vi.hoisted(() => ({ sendMgmtRepInvite: vi.fn(), sendAdminInvite: vi.fn(), sendRoleAddedEmail: vi.fn() }));
vi.mock("@/lib/email", async (original) => ({ ...(await original<typeof import("@/lib/email")>()), ...mail }));

import { POST as inviteMgmtRep } from "@/app/api/admin/invite-mgmt/route";
import { GET as listMembers, POST as addMember } from "@/app/api/admin/members/route";
import { DELETE as removeMember, PATCH as changeMember } from "@/app/api/admin/members/[id]/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { POST as tenantLogin } from "@/app/api/auth/tenant/route";
import { getSession } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { can, permissionsFor, type Permission } from "@/lib/permissions";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { requestCookies } from "./helpers/cookies";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createComment, createPost, createRole, createSection, createUnit, giveRole } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

// Who gives an admin account a role in a building, changes it and takes it away. Whoever
// holds "assign_roles" there does, for the accounts of that building: nobody gives or
// touches a role that holds more than their own, nobody changes their own, and a building
// is never left with nobody who can give roles.

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const list = () => listMembers();
const add = (body: unknown) => addMember(apiRequest("/api/admin/members", { body }));
const change = (id: string, role: unknown) => changeMember(apiRequest(`/api/admin/members/${id}`, { method: "PATCH", body: { role } }), withId(id));
const remove = (id: string) => removeMember(apiRequest(`/api/admin/members/${id}`, { method: "DELETE" }), withId(id));
const invite = (body: unknown) => inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body }));

const membershipOf = (admin: { id: string }, buildingId: string) => prisma.adminMembership.findUniqueOrThrow({ where: { adminId_buildingId: { adminId: admin.id, buildingId } } });
/** Each account's role in `buildingId`, by address: the key of a built-in role or the name of a defined one. */
async function rolesIn(buildingId: string) {
  const rows = await prisma.adminMembership.findMany({ where: { buildingId }, select: { builtIn: true, role: { select: { name: true } }, admin: { select: { email: true } } } });
  return Object.fromEntries(rows.map((row) => [row.admin.email, row.builtIn ?? row.role?.name]));
}

async function scene() {
  const building = await createBuilding({ name: "Home House" });
  const elsewhere = await createBuilding({ name: "Otherside Towers" });
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: "rep@example.test", name: "Rita Rep" });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: "mgmt@example.test" });
  const otherRep = await createAdmin("tenant_rep", elsewhere.id, { email: "otherside-rep@example.test", name: "Otherside rep" });
  const systemAdmin = await createAdmin("system_admin", null, { email: "system@example.test" });
  const roles = {
    // Gives roles, and holds little else.
    secretary: await createRole({ name: "Building Secretary", permissions: ["comment", "post", "assign_roles"] }),
    helper: await createRole({ name: "Helper", permissions: ["comment"] }),
    // Everything but "board", which only a system admin gives: tests/b9-board.test.ts.
    chair: await createRole({ name: "Building Chair", permissions: permissionsFor("tenant").filter((permission) => permission !== "board") }),
    manager: await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] }),
    observer: await createRole({ name: "Observer", side: "management", permissions: [] }),
  };
  const secretary = await createAdminWithRole(roles.secretary, building.id, { email: "secretary@example.test" });
  const helper = await createAdminWithRole(roles.helper, building.id, { email: "helper@example.test" });
  return { building, elsewhere, tenantRep, mgmtRep, otherRep, systemAdmin, roles, secretary, helper };
}

beforeEach(() => {
  for (const send of Object.values(mail)) send.mockResolvedValue(1);
});

describe("GET /api/admin/members", () => {
  it("shows the tenant rep who has which role in its building, and the roles it may give", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);

    const response = await list();

    expect(response.status).toBe(200);
    const { members, roles } = await response.json();
    const role = (ref: string, key: string | null, name: string, side: string) => ({ ref, key, name, side });
    expect(members).toEqual([
      { id: (await membershipOf(s.tenantRep, s.building.id)).id, email: "rep@example.test", name: "Rita Rep", role: role("tenant_rep", "tenant_rep", "", "tenant"), you: true, mayChange: false },
      { id: (await membershipOf(s.mgmtRep, s.building.id)).id, email: "mgmt@example.test", name: null, role: role("mgmt_rep", "mgmt_rep", "", "management"), you: false, mayChange: true },
      { id: (await membershipOf(s.secretary, s.building.id)).id, email: "secretary@example.test", name: null, role: role(s.roles.secretary.id, null, "Building Secretary", "tenant"), you: false, mayChange: true },
      { id: (await membershipOf(s.helper, s.building.id)).id, email: "helper@example.test", name: null, role: role(s.roles.helper.id, null, "Helper", "tenant"), you: false, mayChange: true },
    ]);
    // Everything a building has to give: the tenant rep holds all of it.
    expect(roles.map((offered: { ref: string }) => offered.ref)).toEqual(["tenant_rep", "mgmt_rep", s.roles.chair.id, s.roles.secretary.id, s.roles.helper.id, s.roles.observer.id, s.roles.manager.id]);
    expect(roles[0]).toEqual({ ref: "tenant_rep", key: "tenant_rep", name: "", side: "tenant", permissions: permissionsFor("tenant").filter((permission) => permission !== "board") });
    // Nothing of the building next door, and no system admin.
    expect(JSON.stringify({ members, roles })).not.toMatch(/otherside|system@/i);
  });

  it("offers an admin only the roles that hold no more than its own, and lets it touch only the accounts that hold no more", async () => {
    const s = await scene();
    await signInAsAdmin(s.secretary);

    const { members, roles } = await (await list()).json();

    expect(roles.map((offered: { name: string; key: string | null }) => offered.key ?? offered.name)).toEqual(["mgmt_rep", "Building Secretary", "Helper", "Observer", "Property Manager"]);
    expect(Object.fromEntries(members.map((member: { email: string; mayChange: boolean }) => [member.email, member.mayChange]))).toEqual({
      "rep@example.test": false,
      "mgmt@example.test": true,
      "secretary@example.test": false,
      "helper@example.test": true,
    });
  });

  it("is for whoever gives roles in the building, and nobody else", async () => {
    const s = await scene();
    const statusFor = async (signIn: () => Promise<unknown>) => {
      signOut();
      await signIn();
      return (await list()).status;
    };

    expect(await statusFor(async () => undefined)).toBe(401);
    expect(await statusFor(async () => signInAsUnit(await createUnit(s.building.id)))).toBe(401);
    expect(await statusFor(() => signInAsAdmin(s.mgmtRep))).toBe(403);
    expect(await statusFor(() => signInAsAdmin(s.helper))).toBe(403);
    expect(await statusFor(() => signInAsAdmin(s.systemAdmin))).toBe(400);
    expect(await statusFor(() => signInAsAdmin(s.systemAdmin, s.building.id))).toBe(200);
    expect(await statusFor(() => signInAsAdmin(s.secretary))).toBe(200);
  });
});

describe("POST /api/admin/members", () => {
  it("gives a new address an account with the role, and emails it a temporary password that signs it in", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);

    const response = await add({ email: " New.Helper@Example.TEST ", name: " Nell Newcomer ", role: s.roles.helper.id });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    const account = await prisma.admin.findUniqueOrThrow({ where: { email: "new.helper@example.test" } });
    expect(account).toMatchObject({ name: "Nell Newcomer", isSystemAdmin: false, invitedBy: s.tenantRep.id });
    expect(await rolesIn(s.building.id)).toMatchObject({ "new.helper@example.test": "Helper" });
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_granted", buildingId: s.building.id, actorRole: "tenant_rep", actorId: s.tenantRep.id, subjectId: account.id, details: { role: "Helper" } }),
    ]);
    // The email names the building and the role, and carries the password.
    expect(mail.sendAdminInvite).toHaveBeenCalledTimes(1);
    const [to, buildingName, roleName, temporaryPassword] = mail.sendAdminInvite.mock.calls[0];
    expect([to, buildingName, roleName]).toEqual(["new.helper@example.test", "Home House", "Helper"]);
    expect(account.passwordHash).not.toContain(temporaryPassword);
    expect(mail.sendMgmtRepInvite).not.toHaveBeenCalled();
    expect(mail.sendRoleAddedEmail).not.toHaveBeenCalled();
    signOut();
    const login = await adminLogin(apiRequest("/api/auth/admin", { body: { email: to, password: temporaryPassword } }));
    expect(await login.json()).toEqual({ success: true, role: "Helper" });
    expect(await getSession()).toMatchObject({ buildingId: s.building.id, side: "tenant", permissions: ["comment"] });
  });

  it("invites a management rep with the email a management rep always got", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);

    expect((await add({ email: "manager@example.test", role: "mgmt_rep" })).status).toBe(200);

    expect(mail.sendMgmtRepInvite).toHaveBeenCalledTimes(1);
    expect(mail.sendMgmtRepInvite.mock.calls[0].slice(0, 2)).toEqual(["manager@example.test", "Home House"]);
    expect(mail.sendAdminInvite).not.toHaveBeenCalled();
    expect((await auditEntries())[0]).toMatchObject({ kind: "role_granted", details: { role: { code: "mgmt_rep" } } });
  });

  it("gives an address that already has an account a role in this building: the same account, and no second one", async () => {
    const s = await scene();
    const known = await passwordHashFor("the-password-they-already-have");
    await prisma.admin.update({ where: { id: s.otherRep.id }, data: { passwordHash: known } });
    await signInAsAdmin(s.tenantRep);
    const accounts = await prisma.admin.count();

    const response = await add({ email: "Otherside-Rep@example.test", name: "A name the inviter typed", role: s.roles.manager.id });

    // Answered as for a new address: the inviter is not told that the account existed.
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await prisma.admin.count()).toBe(accounts);
    // The account is theirs: its name and its password stay as they were.
    expect(await prisma.admin.findUniqueOrThrow({ where: { id: s.otherRep.id } })).toMatchObject({ name: "Otherside rep", passwordHash: known, invitedBy: null });
    expect(await rolesIn(s.building.id)).toMatchObject({ "otherside-rep@example.test": "Property Manager" });
    expect(await rolesIn(s.elsewhere.id)).toEqual({ "otherside-rep@example.test": "tenant_rep" });
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_added", buildingId: s.building.id, actorRole: "tenant_rep", actorId: s.tenantRep.id, subjectId: s.otherRep.id, details: { role: "Property Manager" } }),
    ]);
    // No password is sent to an account that has one.
    expect(mail.sendRoleAddedEmail.mock.calls).toEqual([["otherside-rep@example.test", "Home House", "Property Manager (management)"]]);
    expect(mail.sendAdminInvite).not.toHaveBeenCalled();
    expect(mail.sendMgmtRepInvite).not.toHaveBeenCalled();
  });

  it("refuses an address that has a role in this building already, and a system admin's", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const before = await everyRow();

    expect((await add({ email: "mgmt@example.test", role: s.roles.helper.id })).status).toBe(409);
    expect((await add({ email: "MGMT@example.test", role: "mgmt_rep" })).status).toBe(409);
    // The system admin's own powers are not a tenant rep's to give, to take or to add to.
    expect((await add({ email: "system@example.test", role: "tenant_rep" })).status).toBe(409);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    for (const send of Object.values(mail)) expect(send).not.toHaveBeenCalled();
  });

  describe("nobody gives more than they hold", () => {
    it.each([
      ["the tenant rep's role", () => "tenant_rep"],
      ["a role that holds everything a building has", (s: Awaited<ReturnType<typeof scene>>) => s.roles.chair.id],
    ])("an admin who holds less is refused %s, for a new address and for an account that exists", async (_, role) => {
      const s = await scene();
      await signInAsAdmin(s.secretary);
      const before = await everyRow();

      expect((await add({ email: "friend@example.test", role: role(s) })).status).toBe(403);
      expect((await add({ email: "otherside-rep@example.test", role: role(s) })).status).toBe(403);

      expect(rowsChanged(before, await everyRow())).toEqual([]);
      for (const send of Object.values(mail)) expect(send).not.toHaveBeenCalled();
    });

    it("the same admin gives every role that holds no more than its own", async () => {
      const s = await scene();
      await signInAsAdmin(s.secretary);

      for (const [n, role] of ["mgmt_rep", s.roles.secretary.id, s.roles.helper.id, s.roles.manager.id, s.roles.observer.id].entries()) {
        expect((await add({ email: `friend-${n}@example.test`, role })).status).toBe(200);
      }
    });

    it("nobody gives the system admin's role: it is not a role of a building", async () => {
      const s = await scene();
      await signInAsAdmin(s.systemAdmin, s.building.id);
      const before = await everyRow();

      for (const role of ["system_admin", "System Admin", "*", "", null, undefined, 7, ["tenant_rep"], { key: "tenant_rep" }, "00000000-0000-4000-8000-000000000000", "role\0"]) {
        const response = await add({ email: "friend@example.test", role });
        expect([400, 404], String(role)).toContain(response.status);
      }

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });

  it.each([
    ["a management rep", (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(s.mgmtRep), 403],
    ["an admin on the tenant side whose role does not give roles", (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(s.helper), 403],
    ["a unit", async (s: Awaited<ReturnType<typeof scene>>) => signInAsUnit(await createUnit(s.building.id)), 401],
    ["a visitor with no session", async () => undefined, 401],
    ["a system admin that has entered no building", (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(s.systemAdmin), 400],
  ])("refuses %s", async (_, signIn, status) => {
    const s = await scene();
    await signIn(s);
    const before = await everyRow();

    // The least there is to give: an observer on the management side.
    expect((await add({ email: "friend@example.test", role: s.roles.observer.id })).status).toBe(status);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it.each([
    ["no address", { role: "mgmt_rep" }],
    ["an address with no @", { email: "manager.example.test", role: "mgmt_rep" }],
    ["two addresses", { email: "manager@example.test,other@example.test", role: "mgmt_rep" }],
    ["a name of 101 characters", { email: "manager@example.test", name: "n".repeat(101), role: "mgmt_rep" }],
    ["no role", { email: "manager@example.test" }],
    ["a body that is not an object", "manager@example.test"],
  ])("refuses %s", async (_, body) => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const before = await everyRow();

    expect((await add(body)).status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("counts with the invitations of a management rep: ten new roles an hour for one admin", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    for (let n = 0; n < 5; n++) {
      expect((await add({ email: `helper-${n}@example.test`, role: s.roles.helper.id })).status).toBe(200);
      expect((await invite({ email: `manager-${n}@example.test` })).status).toBe(200);
    }

    const blocked = await add({ email: "one.more@example.test", role: s.roles.helper.id });

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await invite({ email: "and.another@example.test" })).status).toBe(429);
  });
});

describe("POST /api/admin/invite-mgmt, for an address that has an account in another building", () => {
  it("makes that account a management rep here as well, with the password it has", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const accounts = await prisma.admin.count();

    const response = await invite({ email: "otherside-rep@example.test" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await prisma.admin.count()).toBe(accounts);
    expect(await rolesIn(s.building.id)).toMatchObject({ "otherside-rep@example.test": "mgmt_rep" });
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_added", buildingId: s.building.id, actorRole: "tenant_rep", actorId: s.tenantRep.id, subjectId: s.otherRep.id, details: { role: { code: "mgmt_rep" } } }),
    ]);
    expect(mail.sendRoleAddedEmail.mock.calls).toEqual([["otherside-rep@example.test", "Home House", "Management Rep"]]);
    expect(mail.sendMgmtRepInvite).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/members/[id]", () => {
  it("changes the role an account has in the building, and records from what to what", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const membership = await membershipOf(s.mgmtRep, s.building.id);

    const response = await change(membership.id, s.roles.observer.id);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: membership.id, role: s.roles.observer.id });
    expect(await rolesIn(s.building.id)).toMatchObject({ "mgmt@example.test": "Observer" });
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_changed", buildingId: s.building.id, actorRole: "tenant_rep", actorId: s.tenantRep.id, subjectId: s.mgmtRep.id, details: { from: { code: "mgmt_rep" }, to: "Observer" } }),
    ]);
    // And back, to a built-in role.
    expect((await change(membership.id, "mgmt_rep")).status).toBe(200);
    expect(await rolesIn(s.building.id)).toMatchObject({ "mgmt@example.test": "mgmt_rep" });
    expect((await auditEntries())[1]).toMatchObject({ kind: "role_changed", details: { from: "Observer", to: { code: "mgmt_rep" } } });
  });

  it("takes effect at once, for a session that is already open", async () => {
    const s = await scene();
    const helperToken = await signInAsAdmin(s.helper);
    expect(await getSession()).toMatchObject({ side: "tenant", permissions: ["comment"] });

    await signInAsAdmin(s.tenantRep);
    await change((await membershipOf(s.helper, s.building.id)).id, s.roles.observer.id);

    requestCookies.set(COOKIE_NAME, helperToken);
    expect(await getSession()).toMatchObject({ role: "Observer", side: "management", permissions: [] });
  });

  it("changes nothing and records nothing when the account already has the role", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const before = await everyRow();

    expect((await change((await membershipOf(s.mgmtRep, s.building.id)).id, "mgmt_rep")).status).toBe(200);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("lets nobody change their own role, up or down", async () => {
    const s = await scene();
    for (const [admin, roles] of [
      [s.secretary, ["tenant_rep", s.roles.chair.id, s.roles.helper.id, "mgmt_rep"]],
      [s.tenantRep, [s.roles.helper.id, "mgmt_rep"]],
    ] as const) {
      await signInAsAdmin(admin);
      const own = await membershipOf(admin, s.building.id);
      const before = await everyRow();

      for (const role of roles) expect((await change(own.id, role)).status).toBe(403);
      expect((await remove(own.id)).status).toBe(403);

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    }
  });

  it("lets nobody touch an account whose role holds more than their own, or give one that does", async () => {
    const s = await scene();
    await signInAsAdmin(s.secretary);
    const before = await everyRow();
    const repMembership = await membershipOf(s.tenantRep, s.building.id);
    const helperMembership = await membershipOf(s.helper, s.building.id);

    // The tenant rep holds more than the secretary: it is not the secretary's to demote or remove.
    expect((await change(repMembership.id, s.roles.helper.id)).status).toBe(403);
    expect((await remove(repMembership.id)).status).toBe(403);
    // The helper holds less, but the tenant rep's role is more than the secretary can give.
    expect((await change(helperMembership.id, "tenant_rep")).status).toBe(403);
    expect((await change(helperMembership.id, s.roles.chair.id)).status).toBe(403);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    // What is within its own: the helper becomes a secretary, or an observer.
    expect((await change(helperMembership.id, s.roles.secretary.id)).status).toBe(200);
    expect((await change(helperMembership.id, s.roles.observer.id)).status).toBe(200);
  });

  it.each([
    ["a role that does not exist", "00000000-0000-4000-8000-000000000000", 404],
    ["the system admin's role", "system_admin", 404],
    ["no role", undefined, 400],
    ["a role that is not text", { key: "tenant_rep" }, 400],
  ])("refuses %s", async (_, role, status) => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const before = await everyRow();

    expect((await change((await membershipOf(s.mgmtRep, s.building.id)).id, role)).status).toBe(status);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("never leaves a building with nobody who can give roles", async () => {
    const s = await scene();
    // A building whose only one who gives roles is its tenant rep.
    const lone = await createBuilding();
    const loneRep = await createAdmin("tenant_rep", lone.id);
    const loneMgmt = await createAdmin("mgmt_rep", lone.id);
    const membership = await membershipOf(loneRep, lone.id);
    // Only a system admin could do it: the rep cannot change its own role, and nobody else there may touch it.
    await signInAsAdmin(s.systemAdmin, lone.id);
    const before = await everyRow();

    expect((await change(membership.id, "mgmt_rep")).status).toBe(409);
    expect((await change(membership.id, s.roles.helper.id)).status).toBe(409);
    expect((await remove(membership.id)).status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    // With a second account that gives roles, the first can go.
    expect((await change((await membershipOf(loneMgmt, lone.id)).id, s.roles.secretary.id)).status).toBe(200);
    expect((await remove(membership.id)).status).toBe(200);
    expect(await rolesIn(lone.id)).toEqual({ [loneMgmt.email]: "Building Secretary" });
  });
});

describe("DELETE /api/admin/members/[id]", () => {
  it("takes the role away: the account is out of the building at once, and what it wrote stays signed", async () => {
    const s = await scene();
    const section = await createSection(s.building.id);
    const post = await createPost(section, { unitId: (await createUnit(s.building.id)).id });
    const comment = await createComment(post.id, { adminId: s.mgmtRep.id });
    const mgmtToken = await signInAsAdmin(s.mgmtRep);
    expect(await getSession()).not.toBeNull();
    const membership = await membershipOf(s.mgmtRep, s.building.id);

    await signInAsAdmin(s.tenantRep);
    const response = await remove(membership.id);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await rolesIn(s.building.id)).not.toHaveProperty("mgmt@example.test");
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_removed", buildingId: s.building.id, actorRole: "tenant_rep", actorId: s.tenantRep.id, subjectId: s.mgmtRep.id, details: { role: { code: "mgmt_rep" } } }),
    ]);
    // The session it had open is gone, and the cookie opens nothing.
    expect(await prisma.session.count({ where: { adminId: s.mgmtRep.id } })).toBe(0);
    requestCookies.set(COOKIE_NAME, mgmtToken);
    expect(await getSession()).toBeNull();
    // The account stays, and so does what it wrote, under the role it wrote it in.
    expect(await prisma.admin.findUnique({ where: { id: s.mgmtRep.id } })).not.toBeNull();
    expect(await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } })).toMatchObject({ adminId: s.mgmtRep.id, authorRole: "mgmt_rep", authorSide: "management" });
  });

  it("leaves the account its role in another building, and the session it has open there", async () => {
    const s = await scene();
    // The rep next door is a management rep here as well.
    const here = await giveRole(s.otherRep, s.building.id, "mgmt_rep");
    await signInAsAdmin(here);
    const thereToken = await signInAsAdmin(s.otherRep);

    await signInAsAdmin(s.tenantRep);
    expect((await remove((await membershipOf(s.otherRep, s.building.id)).id)).status).toBe(200);

    expect(await rolesIn(s.elsewhere.id)).toEqual({ "otherside-rep@example.test": "tenant_rep" });
    expect(await prisma.session.findMany({ where: { adminId: s.otherRep.id }, select: { buildingId: true } })).toEqual([{ buildingId: s.elsewhere.id }]);
    requestCookies.set(COOKIE_NAME, thereToken);
    expect(await getSession()).toMatchObject({ buildingId: s.elsewhere.id, role: "tenant_rep" });
  });

  it("leaves an account with no role anywhere nothing to sign in to", async () => {
    const s = await scene();
    const password = "the-password-of-the-helper";
    await prisma.admin.update({ where: { id: s.helper.id }, data: { passwordHash: await passwordHashFor(password) } });
    await signInAsAdmin(s.tenantRep);
    await remove((await membershipOf(s.helper, s.building.id)).id);
    signOut();

    // An admin can sign in at either page, and neither lets this account in.
    const atTheAdminPage = await adminLogin(apiRequest("/api/auth/admin", { body: { email: "helper@example.test", password } }));
    const atTheTenantPage = await tenantLogin(apiRequest("/api/auth/tenant", { body: { username: "helper@example.test", password } }));

    expect([atTheAdminPage.status, atTheTenantPage.status]).toEqual([403, 403]);
    expect(await prisma.session.count({ where: { adminId: s.helper.id } })).toBe(0);
    expect(await getSession()).toBeNull();
    // A wrong password is answered as for any account: nothing says that this one has no role.
    const wrong = await adminLogin(apiRequest("/api/auth/admin", { body: { email: "helper@example.test", password: "not-the-password" } }));
    const wrongAtTheTenantPage = await tenantLogin(apiRequest("/api/auth/tenant", { body: { username: "helper@example.test", password: "not-the-password" } }));
    expect([wrong.status, wrongAtTheTenantPage.status]).toEqual([401, 401]);
  });
});

describe("the accounts of another building, and accounts that are not in a building at all", () => {
  it("are not found: not to change, and not to take away", async () => {
    const s = await scene();
    const otherMembership = await membershipOf(s.otherRep, s.elsewhere.id);
    for (const admin of [s.tenantRep, s.secretary]) {
      await signInAsAdmin(admin);
      const before = await everyRow();

      expect((await change(otherMembership.id, "mgmt_rep")).status).toBe(404);
      expect((await remove(otherMembership.id)).status).toBe(404);
      // An admin's id is not a membership's, and neither is anything else.
      for (const id of [s.otherRep.id, s.systemAdmin.id, s.mgmtRep.id, "00000000-0000-4000-8000-000000000000", "member\0"]) {
        expect((await change(id, "mgmt_rep")).status).toBe(404);
        expect((await remove(id)).status).toBe(404);
      }

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    }
  });

  it("are out of reach of a system admin that has entered another building, too", async () => {
    const s = await scene();
    await signInAsAdmin(s.systemAdmin, s.elsewhere.id);
    const before = await everyRow();

    expect((await change((await membershipOf(s.mgmtRep, s.building.id)).id, s.roles.observer.id)).status).toBe(404);
    expect((await remove((await membershipOf(s.helper, s.building.id)).id)).status).toBe(404);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("who changes and takes away roles", () => {
  it.each([
    ["a management rep", (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(s.mgmtRep), 403],
    ["an admin on the management side with a defined role", async (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(await createAdminWithRole(s.roles.manager, s.building.id)), 403],
    ["an admin on the tenant side whose role does not give roles", (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(s.helper), 403],
    ["a unit", async (s: Awaited<ReturnType<typeof scene>>) => signInAsUnit(await createUnit(s.building.id)), 401],
    ["a visitor with no session", async () => undefined, 401],
    ["a system admin that has entered no building", (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin(s.systemAdmin), 400],
  ])("is not %s", async (_, signIn, status) => {
    const s = await scene();
    const observer = await createAdminWithRole(s.roles.observer, s.building.id);
    const membership = await membershipOf(observer, s.building.id);
    await signIn(s);
    const before = await everyRow();

    expect((await change(membership.id, "mgmt_rep")).status).toBe(status);
    expect((await remove(membership.id)).status).toBe(status);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is never the management side, whatever a role there is said to hold", async () => {
    const s = await scene();
    // A row no route would write: the database refuses it, so the wall is tried one layer further in.
    const smuggled = { type: "admin", side: "management", permissions: permissionsFor("tenant") as Permission[], buildingId: s.building.id };
    expect(can(smuggled, "assign_roles")).toBe(false);
    await expect(prisma.role.create({ data: { name: "Friendly Manager", side: "management", permissions: ["assign_roles"] } })).rejects.toThrow();
  });
});

describe("a role given, changed or taken away and its entry in the audit log", () => {
  beforeEach(refuseAuditEntries);
  afterEach(acceptAuditEntries);

  it("are one: nothing is done when the entry cannot be written", async () => {
    const s = await scene();
    await signInAsAdmin(s.tenantRep);
    const membership = await membershipOf(s.mgmtRep, s.building.id);
    const before = await everyRow();

    await expect(add({ email: "friend@example.test", role: s.roles.helper.id })).rejects.toThrow();
    await expect(add({ email: "otherside-rep@example.test", role: s.roles.helper.id })).rejects.toThrow();
    await expect(invite({ email: "otherside-rep@example.test" })).rejects.toThrow();
    await expect(change(membership.id, s.roles.observer.id)).rejects.toThrow();
    await expect(remove(membership.id)).rejects.toThrow();

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    for (const send of Object.values(mail)) expect(send).not.toHaveBeenCalled();
  });
});
