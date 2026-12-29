import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { POST as tenantLogin } from "@/app/api/auth/tenant/route";
import { PATCH } from "@/app/api/settings/route";
import { createAdminSession, createUnitSession, getSession, sessionTokenHash } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { passwordHashFor, cheapPasswordHashing } from "./helpers/accounts";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { adminAsBefore } from "./helpers/admins";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

const PASSWORD = "the-current-password";
const NEW_PASSWORD = "a-brand-new-password";

const patch = (body: unknown) => PATCH(apiRequest("/api/settings", { method: "PATCH", body }));

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000);

async function signedInUnit(overrides: Parameters<typeof createUnit>[1] = {}) {
  const building = await createBuilding();
  const unit = await createUnit(building.id, {
    firstName: "Maria",
    email: "maria@example.test",
    username: "maria_l",
    passwordHash: await passwordHashFor(PASSWORD),
    ...overrides,
  });
  const token = await signInAsUnit(unit);
  return { unit, token };
}

const storedUnit = (unit: { id: string }) => prisma.unit.findUniqueOrThrow({ where: { id: unit.id } });
const storedAdmin = (admin: { id: string }) => adminAsBefore(admin.id);

describe("PATCH /api/settings as a unit", () => {
  it("updates the profile and the notification choices", async () => {
    const { unit } = await signedInUnit();

    const response = await patch({
      firstName: " Mariana ",
      lastName: "Lopez",
      phone: "(212) 555-0100",
      username: "Mariana_L",
      notifyComments: false,
    });

    expect(response.status).toBe(200);
    expect(await storedUnit(unit)).toMatchObject({
      firstName: "Mariana",
      lastName: "Lopez",
      phone: "(212) 555-0100",
      username: "mariana_l",
      notifyComments: false,
      notifyNewPosts: true,
    });
  });

  it("stores a new address in lowercase, and the tenant can sign in with it however it is typed", async () => {
    const { unit } = await signedInUnit();

    const response = await patch({ email: " Maria.Lopez@Example.TEST ", currentPassword: PASSWORD });

    expect(response.status).toBe(200);
    expect((await storedUnit(unit)).email).toBe("maria.lopez@example.test");
    signOut();
    const login = await tenantLogin(
      apiRequest("/api/auth/tenant", { body: { username: "MARIA.LOPEZ@example.test", password: PASSWORD } }),
    );
    expect(login.status).toBe(200);
  });

  // The address is where a reset link goes, so changing it is changing who can take the
  // account. A session alone (a phone left unlocked, a scanned door code) is not enough.
  it.each([
    ["no password", {}, 400],
    ["the wrong password", { currentPassword: "not-the-password" }, 401],
  ])("does not change the address with %s", async (_case, credentials, status) => {
    const { unit } = await signedInUnit();

    const response = await patch({ firstName: "Changed", email: "someone.else@example.test", ...credentials });

    expect(response.status).toBe(status);
    expect(await storedUnit(unit)).toMatchObject({ firstName: "Maria", email: "maria@example.test" });
  });

  it("asks for no password when the address sent is the one already stored", async () => {
    const { unit } = await signedInUnit();

    const response = await patch({ firstName: "Mariana", email: "Maria@Example.test", username: "maria_l" });

    expect(response.status).toBe(200);
    expect(await storedUnit(unit)).toMatchObject({ firstName: "Mariana", email: "maria@example.test" });
  });

  it("drops the reset links sent to the old address when the address changes", async () => {
    const { unit } = await signedInUnit();
    await prisma.passwordResetToken.create({ data: { tokenHash: "a".repeat(64), unitId: unit.id, expiresAt: inAnHour() } });

    await patch({ email: "new.address@example.test", currentPassword: PASSWORD });

    expect(await prisma.passwordResetToken.count()).toBe(0);
  });

  it.each([
    ["the same address", "taken@example.test"],
    ["the same address in other letter case", "TAKEN@example.test"],
  ])("refuses %s as another unit has", async (_case, email) => {
    const { unit } = await signedInUnit();
    const elsewhere = await createBuilding();
    await createUnit(elsewhere.id, { email: "taken@example.test" });

    const response = await patch({ email, currentPassword: PASSWORD });

    expect(response.status).toBe(409);
    expect((await storedUnit(unit)).email).toBe("maria@example.test");
  });

  it("does not say whether an address is taken to a caller who cannot give the password", async () => {
    await signedInUnit();
    const elsewhere = await createBuilding();
    await createUnit(elsewhere.id, { email: "taken@example.test" });

    const taken = await patch({ email: "taken@example.test", currentPassword: "not-the-password" });
    const free = await patch({ email: "free@example.test", currentPassword: "not-the-password" });

    expect(taken.status).toBe(401);
    expect(await taken.json()).toEqual(await free.json());
  });

  it("refuses a username that another unit has", async () => {
    const { unit } = await signedInUnit();
    const elsewhere = await createBuilding();
    await createUnit(elsewhere.id, { username: "taken_name" });

    const response = await patch({ username: "Taken_Name" });

    expect(response.status).toBe(409);
    expect((await storedUnit(unit)).username).toBe("maria_l");
  });

  it.each([
    ["an address with a display name", { email: "Maria <maria@example.test>", currentPassword: PASSWORD }],
    ["two addresses", { email: "a@example.test,b@example.test", currentPassword: PASSWORD }],
    ["an empty address", { email: "  " }],
    ["an address that is not text", { email: 5 }],
    ["a first name of 101 characters", { firstName: "m".repeat(101) }],
    ["an empty first name", { firstName: "  " }],
    ["a first name that is not text", { firstName: { first: "Maria" } }],
    ["a last name of 101 characters", { lastName: "l".repeat(101) }],
    ["a last name that is not text", { lastName: 7 }],
    ["a phone number of 31 characters", { phone: "5".repeat(31) }],
    ["a phone number that is not text", { phone: 2125550100 }],
    ["a username with a hyphen", { username: "maria-l" }],
    ["a username that is not text", { username: ["maria_l"] }],
    ["a notification choice that is not yes or no", { notifyComments: "no" }],
    ["nothing to change", {}],
    ["a body that is not an object", "firstName=Changed"],
  ])("refuses %s", async (_case, body) => {
    const { unit } = await signedInUnit();

    const response = await patch(body);

    expect(response.status).toBe(400);
    expect(await storedUnit(unit)).toMatchObject({ firstName: "Maria", email: "maria@example.test", username: "maria_l" });
  });

  it("clears the optional fields when they are sent empty", async () => {
    const { unit } = await signedInUnit({ lastName: "Lopez", phone: "(212) 555-0100" });

    await patch({ lastName: "", phone: " " });

    expect(await storedUnit(unit)).toMatchObject({ lastName: null, phone: null });
  });

  it("changes the password for the right current password", async () => {
    const { unit } = await signedInUnit();

    const response = await patch({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(200);
    const { passwordHash } = await storedUnit(unit);
    expect(await bcrypt.compare(NEW_PASSWORD, passwordHash!)).toBe(true);
    expect(await bcrypt.compare(PASSWORD, passwordHash!)).toBe(false);
  });

  it.each([
    ["no current password", { newPassword: NEW_PASSWORD }, 400],
    ["the wrong current password", { currentPassword: "not-the-password", newPassword: NEW_PASSWORD }, 401],
    ["a new password of 7 characters", { currentPassword: PASSWORD, newPassword: "1234567" }, 400],
    ["a new password of 129 characters", { currentPassword: PASSWORD, newPassword: "p".repeat(129) }, 400],
    ["a new password that is not text", { currentPassword: PASSWORD, newPassword: 12345678 }, 400],
  ])("keeps the password with %s", async (_case, body, status) => {
    const { unit } = await signedInUnit();

    const response = await patch(body);

    expect(response.status).toBe(status);
    expect(await bcrypt.compare(PASSWORD, (await storedUnit(unit)).passwordHash!)).toBe(true);
  });

  it("signs the unit out everywhere else when the password changes, and drops its reset links", async () => {
    const { unit, token } = await signedInUnit();
    await createUnitSession(unit.id, unit.buildingId);
    const neighbour = await createUnit(unit.buildingId);
    const neighbourSession = await createUnitSession(neighbour.id, neighbour.buildingId);
    await prisma.passwordResetToken.createMany({
      data: [
        { tokenHash: "a".repeat(64), unitId: unit.id, expiresAt: inAnHour() },
        { tokenHash: "b".repeat(64), unitId: neighbour.id, expiresAt: inAnHour() },
      ],
    });

    await patch({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    const sessions = (await prisma.session.findMany()).map((session) => session.tokenHash);
    expect(sessions.sort()).toEqual([token, neighbourSession].map(sessionTokenHash).sort());
    expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id });
    expect((await prisma.passwordResetToken.findMany()).map((row) => row.unitId)).toEqual([neighbour.id]);
  });

  it("keeps the other sessions when only the profile changes", async () => {
    const { unit } = await signedInUnit();
    await createUnitSession(unit.id, unit.buildingId);

    await patch({ firstName: "Mariana" });

    expect(await prisma.session.count()).toBe(2);
  });

  it("allows ten checks of the current password in fifteen minutes, then refuses even the right one", async () => {
    const { unit } = await signedInUnit();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await patch({ currentPassword: `guess-number-${attempt}`, newPassword: NEW_PASSWORD })).status).toBe(401);
    }

    const blocked = await patch({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await bcrypt.compare(PASSWORD, (await storedUnit(unit)).passwordHash!)).toBe(true);
  });

  // "Taken" answers tell a unit that an account exists somewhere on the site.
  it("allows ten changes of username or address in an hour", async () => {
    const { unit } = await signedInUnit();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await patch({ username: `name_${attempt}` })).status).toBe(200);
    }

    expect((await patch({ username: "one_more" })).status).toBe(429);
    expect((await storedUnit(unit)).username).toBe("name_9");
    // The rest of the profile is not held back.
    expect((await patch({ firstName: "Mariana", username: "name_9" })).status).toBe(200);
  });
});

describe("PATCH /api/settings as an admin", () => {
  async function signedInAdmin(role: "tenant_rep" | "mgmt_rep" | "system_admin" = "tenant_rep") {
    const building = await createBuilding();
    const admin = await createAdmin(role, role === "system_admin" ? null : building.id, {
      email: "admin@example.test",
      name: "Sam",
      passwordHash: await passwordHashFor(PASSWORD),
    });
    const token = await signInAsAdmin(admin);
    return { admin, token, building };
  }

  const signIn = (password: string) =>
    adminLogin(apiRequest("/api/auth/admin", { body: { email: "admin@example.test", password } }));

  it.each(["tenant_rep", "mgmt_rep", "system_admin"] as const)("lets a %s change their own password", async (role) => {
    const { admin } = await signedInAdmin(role);

    const response = await patch({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(200);
    expect(await bcrypt.compare(NEW_PASSWORD, (await storedAdmin(admin)).passwordHash)).toBe(true);
    signOut();
    expect((await signIn(PASSWORD)).status).toBe(401);
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
  });

  it.each([
    ["no current password", { newPassword: NEW_PASSWORD }, 400],
    ["an empty current password", { currentPassword: "", newPassword: NEW_PASSWORD }, 400],
    ["the wrong current password", { currentPassword: "not-the-password", newPassword: NEW_PASSWORD }, 401],
    ["a new password of 7 characters", { currentPassword: PASSWORD, newPassword: "1234567" }, 400],
    ["a new password of 129 characters", { currentPassword: PASSWORD, newPassword: "p".repeat(129) }, 400],
    ["no new password", { currentPassword: PASSWORD }, 400],
  ])("keeps the password with %s", async (_case, body, status) => {
    const { admin } = await signedInAdmin();

    const response = await patch(body);

    expect(response.status).toBe(status);
    expect(await bcrypt.compare(PASSWORD, (await storedAdmin(admin)).passwordHash)).toBe(true);
  });

  it("signs the admin out everywhere else, keeps this session, and drops their reset links", async () => {
    const { admin, token, building } = await signedInAdmin();
    await createAdminSession(admin.id, building.id);
    const colleague = await createAdmin("mgmt_rep", building.id);
    const colleagueSession = await createAdminSession(colleague.id, building.id);
    await prisma.passwordResetToken.createMany({
      data: [
        { tokenHash: "a".repeat(64), adminId: admin.id, expiresAt: inAnHour() },
        { tokenHash: "b".repeat(64), adminId: colleague.id, expiresAt: inAnHour() },
      ],
    });

    await patch({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    const sessions = (await prisma.session.findMany()).map((session) => session.tokenHash);
    expect(sessions.sort()).toEqual([token, colleagueSession].map(sessionTokenHash).sort());
    expect(await getSession()).toMatchObject({ type: "admin", adminId: admin.id });
    expect((await prisma.passwordResetToken.findMany()).map((row) => row.adminId)).toEqual([colleague.id]);
  });

  it("changes nothing but the password: not the address, the name or the role", async () => {
    const { admin } = await signedInAdmin("mgmt_rep");

    const response = await patch({
      email: "other@example.test",
      name: "Someone Else",
      firstName: "Someone",
      role: "system_admin",
      buildingId: null,
    });

    expect(response.status).toBe(400);
    expect(await storedAdmin(admin)).toMatchObject({ email: "admin@example.test", name: "Sam", role: "mgmt_rep" });
  });

  it("allows ten checks of the current password in fifteen minutes", async () => {
    const { admin } = await signedInAdmin();
    for (let attempt = 0; attempt < 10; attempt++) {
      await patch({ currentPassword: `guess-number-${attempt}`, newPassword: NEW_PASSWORD });
    }

    const blocked = await patch({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(blocked.status).toBe(429);
    expect(await bcrypt.compare(PASSWORD, (await storedAdmin(admin)).passwordHash)).toBe(true);
  });
});

describe("PATCH /api/settings without an account", () => {
  it("refuses an anonymous caller", async () => {
    expect((await patch({ firstName: "Someone" })).status).toBe(401);
  });

  it("refuses a unit that has not registered", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { isRegistered: false });
    await signInAsUnit(unit);

    expect((await patch({ firstName: "Someone" })).status).toBe(401);
    expect((await storedUnit(unit)).firstName).toBeNull();
  });
});
