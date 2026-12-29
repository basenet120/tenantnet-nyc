import { beforeEach, describe, expect, it, vi } from "vitest";

// The invite email is replaced, so the temporary password it would carry can be read here.
const sendMgmtRepInvite = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendMgmtRepInvite,
}));

import AdminDashboardPage from "@/app/admin/page";
import { POST as inviteMgmtRep } from "@/app/api/admin/invite-mgmt/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { prisma } from "@/lib/db";
import { cheapPasswordHashing } from "./helpers/accounts";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { adminsAsBefore } from "./helpers/admins";
import { elementsNamed, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

const invite = (body: unknown) => inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body }));

type Role = "anonymous" | "unit" | "tenant_rep" | "mgmt_rep" | "system_admin";

/** Signs in as `role` in a new building. A system admin has entered that building. */
async function signInAs(role: Role) {
  const building = await createBuilding({ name: "449 West 125th Street" });
  if (role === "unit") await signInAsUnit(await createUnit(building.id));
  if (role === "tenant_rep" || role === "mgmt_rep") await signInAsAdmin(await createAdmin(role, building.id));
  if (role === "system_admin") await signInAsAdmin(await createAdmin("system_admin", null), building.id);
  return building;
}

const invited = async () => (await adminsAsBefore({ invitedBy: { not: null } })).filter((admin) => admin.role === "mgmt_rep");

beforeEach(() => {
  sendMgmtRepInvite.mockResolvedValue(undefined);
});

describe("POST /api/admin/invite-mgmt", () => {
  it.each(["tenant_rep", "system_admin"] as const)("lets a %s invite a management rep to the building", async (role) => {
    const building = await signInAs(role);

    const response = await invite({ email: "manager@example.test", name: " Pat Manager " });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    const [rep, ...others] = await invited();
    expect(others).toEqual([]);
    expect(rep).toMatchObject({ email: "manager@example.test", name: "Pat Manager", role: "mgmt_rep", buildingId: building.id });
  });

  it("emails the invited rep a temporary password that signs them in", async () => {
    await signInAs("tenant_rep");

    await invite({ email: "manager@example.test" });

    expect(sendMgmtRepInvite).toHaveBeenCalledTimes(1);
    const [to, buildingName, temporaryPassword] = sendMgmtRepInvite.mock.calls[0];
    expect([to, buildingName]).toEqual(["manager@example.test", "449 West 125th Street"]);
    const [rep] = await invited();
    expect(rep.passwordHash).not.toContain(temporaryPassword);
    signOut();
    const login = await adminLogin(apiRequest("/api/auth/admin", { body: { email: to, password: temporaryPassword } }));
    expect(await login.json()).toEqual({ success: true, role: "mgmt_rep" });
  });

  it("stores the address in lowercase, so the rep can sign in however they type it", async () => {
    await signInAs("tenant_rep");

    const response = await invite({ email: "  Pat.Manager@Example.TEST " });

    expect(response.status).toBe(200);
    expect((await invited())[0].email).toBe("pat.manager@example.test");
    const temporaryPassword = sendMgmtRepInvite.mock.calls[0][2];
    signOut();
    const login = await adminLogin(
      apiRequest("/api/auth/admin", { body: { email: "PAT.MANAGER@example.test", password: temporaryPassword } }),
    );
    expect(login.status).toBe(200);
  });

  it.each([
    ["a management rep", "mgmt_rep", 403],
    ["a unit", "unit", 401],
    ["an anonymous caller", "anonymous", 401],
  ] as const)("refuses %s", async (_who, role, status) => {
    await signInAs(role);

    const response = await invite({ email: "manager@example.test" });

    expect(response.status).toBe(status);
    expect(await invited()).toEqual([]);
    expect(sendMgmtRepInvite).not.toHaveBeenCalled();
  });

  it("refuses a system admin that has not entered a building", async () => {
    await createBuilding();
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await invite({ email: "manager@example.test" });

    expect(response.status).toBe(400);
    expect(await invited()).toEqual([]);
  });

  // Before phase B7 an address that had an admin account anywhere was refused (409). One
  // account can now have a role in several buildings: tests/b7-assign.test.ts has the rest.
  it.each([
    ["the same address", "taken@example.test"],
    ["the same address in other letter case", "Taken@Example.Test"],
  ])("gives %s as an admin of another building already has a role here as well, and makes no second account", async (_case, email) => {
    const elsewhere = await createBuilding();
    const taken = await createAdmin("tenant_rep", elsewhere.id, { email: "taken@example.test" });
    const building = await signInAs("tenant_rep");

    const response = await invite({ email });

    expect(response.status).toBe(200);
    expect(await adminsAsBefore({ email: "taken@example.test" })).toMatchObject([{ id: taken.id, role: "tenant_rep", buildingId: elsewhere.id }]);
    expect(await prisma.adminMembership.findMany({ where: { adminId: taken.id, buildingId: building.id }, select: { builtIn: true } })).toEqual([{ builtIn: "mgmt_rep" }]);
    // No temporary password for an account that has a password.
    expect(sendMgmtRepInvite).not.toHaveBeenCalled();
  });

  it.each([
    ["the address of an admin of this building", "mgmt_rep"],
    ["the address of a system admin", "system_admin"],
  ] as const)("refuses %s", async (_case, role) => {
    const building = await signInAs("tenant_rep");
    await createAdmin(role, role === "system_admin" ? null : building.id, { email: "taken@example.test" });

    const response = await invite({ email: "Taken@example.test" });

    expect(response.status).toBe(409);
    expect(await invited()).toEqual([]);
    expect(sendMgmtRepInvite).not.toHaveBeenCalled();
  });

  it.each([
    ["no address", {}],
    ["an address with no @", { email: "manager.example.test" }],
    ["a display name", { email: "Pat <manager@example.test>" }],
    ["two addresses", { email: "manager@example.test,other@example.test" }],
    ["an address that is not text", { email: ["manager@example.test"] }],
    ["an address of more than 320 characters", { email: `${"m".repeat(310)}@example.test` }],
    ["a name of 101 characters", { email: "manager@example.test", name: "n".repeat(101) }],
    ["a name that is not text", { email: "manager@example.test", name: { first: "Pat" } }],
    ["a body that is not an object", "manager@example.test"],
  ])("refuses %s", async (_case, body) => {
    await signInAs("tenant_rep");

    const response = await invite(body);

    expect(response.status).toBe(400);
    expect(await invited()).toEqual([]);
    expect(sendMgmtRepInvite).not.toHaveBeenCalled();
  });

  // Every invite makes an account and sends an email to an address the caller picks.
  it("stops an admin after ten invites in an hour", async () => {
    await signInAs("tenant_rep");
    for (let n = 0; n < 10; n++) {
      expect((await invite({ email: `manager-${n}@example.test` })).status).toBe(200);
    }

    const blocked = await invite({ email: "one.more@example.test" });

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await invited()).toHaveLength(10);
  });
});

describe("the invite form on the building admin page", () => {
  const formsOn = async () => elementsNamed(await AdminDashboardPage(), "InviteMgmtForm");

  it.each(["tenant_rep", "system_admin"] as const)("is shown to a %s", async (role) => {
    await signInAs(role);

    expect(await formsOn()).toHaveLength(1);
  });

  // A management rep is the one who gets invited. The page does not give them the form.
  it("is not shown to a management rep", async () => {
    await signInAs("mgmt_rep");

    expect(await formsOn()).toEqual([]);
  });

  it.each(["anonymous", "unit"] as const)("is not reached by %s: the page sends them to the admin sign-in", async (role) => {
    await signInAs(role);

    await expect(AdminDashboardPage()).rejects.toMatchObject(redirectTo("/admin/login"));
  });
});
