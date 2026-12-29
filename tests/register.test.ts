import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { POST as tenantLogin } from "@/app/api/auth/tenant/route";
import { POST as register } from "@/app/api/register/route";
import { GET as readSettings } from "@/app/api/settings/route";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { passwordHashFor, cheapPasswordHashing } from "./helpers/accounts";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

const PASSWORD = "a-test-password";

const details = (overrides: Record<string, unknown> = {}) => ({
  firstName: "Maria",
  email: "maria@example.test",
  username: "maria_l",
  password: PASSWORD,
  ...overrides,
});

const registerRequest = (overrides: Record<string, unknown> = {}, ip?: string) =>
  apiRequest("/api/register", { body: details(overrides), ip });

/** A unit whose door code has been scanned, and nothing more. */
async function scanIn(overrides: Parameters<typeof createUnit>[1] = {}) {
  const building = await createBuilding();
  const unit = await createUnit(building.id, { isRegistered: false, ...overrides });
  await signInAsUnit(unit);
  return unit;
}

const stored = (unit: { id: string }) => prisma.unit.findUniqueOrThrow({ where: { id: unit.id } });

describe("POST /api/register", () => {
  it("gives the unit an account, and only then a session", async () => {
    const unit = await scanIn({ label: "3B" });
    expect(await getSession()).toBeNull();

    const response = await register(
      registerRequest({ firstName: " Maria ", lastName: "Lopez", phone: "(212) 555-0100", username: "Maria_L" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, unitLabel: "3B" });
    const row = await stored(unit);
    expect(row).toMatchObject({
      isRegistered: true,
      firstName: "Maria",
      lastName: "Lopez",
      email: "maria@example.test",
      username: "maria_l",
      phone: "(212) 555-0100",
    });
    expect(await bcrypt.compare(PASSWORD, row.passwordHash!)).toBe(true);
    expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id });
  });

  it("stores the address in lowercase, so the tenant can sign in with it however it is typed", async () => {
    const unit = await scanIn();

    const response = await register(registerRequest({ email: "  Maria.Lopez@Example.TEST " }));

    expect(response.status).toBe(200);
    expect((await stored(unit)).email).toBe("maria.lopez@example.test");

    for (const typed of ["maria.lopez@example.test", "Maria.Lopez@Example.TEST", " MARIA.LOPEZ@EXAMPLE.TEST "]) {
      signOut();
      const login = await tenantLogin(apiRequest("/api/auth/tenant", { body: { username: typed, password: PASSWORD } }));
      expect(login.status, typed).toBe(200);
      expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id });
    }
  });

  it("refuses a caller with no door-code session, an admin, and a unit that has already registered", async () => {
    const building = await createBuilding();

    expect((await register(registerRequest())).status).toBe(401);

    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    expect((await register(registerRequest())).status).toBe(401);

    const registered = await createUnit(building.id, { firstName: "Before" });
    await signInAsUnit(registered);
    expect((await register(registerRequest())).status).toBe(409);
    expect((await stored(registered)).firstName).toBe("Before");
  });

  it.each([
    ["the same address", "taken@example.test"],
    ["the same address in other letter case", "Taken@Example.Test"],
  ])("refuses %s as a unit of any building already has", async (_case, email) => {
    const elsewhere = await createBuilding();
    await createUnit(elsewhere.id, { email: "taken@example.test", username: "someone_else" });
    const unit = await scanIn();

    const response = await register(registerRequest({ email }));

    expect(response.status).toBe(409);
    expect(await stored(unit)).toMatchObject({ isRegistered: false, email: null });
  });

  it("refuses a username that is taken", async () => {
    const elsewhere = await createBuilding();
    await createUnit(elsewhere.id, { username: "maria_l" });
    const unit = await scanIn();

    const response = await register(registerRequest({ username: "MARIA_L" }));

    expect(response.status).toBe(409);
    expect((await stored(unit)).isRegistered).toBe(false);
  });

  it("lets a unit use an address that an admin has: they are separate accounts", async () => {
    const unit = await scanIn();
    await createAdmin("tenant_rep", unit.buildingId, { email: "maria@example.test" });

    expect((await register(registerRequest())).status).toBe(200);
  });

  it.each([
    ["no address", ""],
    ["no @", "maria.example.test"],
    ["a display name", "Maria <maria@example.test>"],
    ["two addresses", "maria@example.test,other@example.test"],
    ["a space inside", "maria lopez@example.test"],
    ["more than 320 characters", `${"m".repeat(310)}@example.test`],
    ["a number", 5],
    ["an object", { address: "maria@example.test" }],
  ])("refuses %s as the email", async (_case, email) => {
    const unit = await scanIn();

    const response = await register(registerRequest({ email }));

    expect(response.status).toBe(400);
    expect((await stored(unit)).isRegistered).toBe(false);
  });

  it.each([
    ["a first name of 101 characters", { firstName: "m".repeat(101) }],
    ["a last name of 101 characters", { lastName: "l".repeat(101) }],
    ["a phone number of 31 characters", { phone: "5".repeat(31) }],
    ["a first name that is not text", { firstName: ["Maria"] }],
    ["a last name that is not text", { lastName: 7 }],
    ["a phone number that is not text", { phone: 2125550100 }],
    ["no first name", { firstName: "   " }],
    ["a username with a space", { username: "maria l" }],
    ["a username of two characters", { username: "ml" }],
    ["a username that is not text", { username: { name: "maria_l" } }],
    ["a password of 7 characters", { password: "1234567" }],
    ["a password of 129 characters", { password: "p".repeat(129) }],
    ["a password that is not text", { password: 12345678 }],
  ])("refuses %s", async (_case, overrides) => {
    const unit = await scanIn();

    const response = await register(registerRequest(overrides));

    expect(response.status).toBe(400);
    expect(await stored(unit)).toMatchObject({ isRegistered: false, passwordHash: null });
  });

  it("accepts names and a phone number of exactly the longest length, and a password of 128 characters", async () => {
    const unit = await scanIn();

    const response = await register(
      registerRequest({ firstName: "m".repeat(100), lastName: "l".repeat(100), phone: "5".repeat(30), password: "p".repeat(128) }),
    );

    expect(response.status).toBe(200);
    expect((await stored(unit)).firstName).toHaveLength(100);
  });

  it("answers a body that is not JSON with 400", async () => {
    await scanIn();

    const response = await register(
      apiRequest("/api/register", { method: "POST", headers: { "content-type": "application/json" } }),
    );

    expect(response.status).toBe(400);
  });

  // Whether a username or an address is taken is something the answer cannot hide, so a unit
  // gets only so many tries at it.
  it("stops a unit after ten attempts in an hour, wherever they come from", async () => {
    const elsewhere = await createBuilding();
    await createUnit(elsewhere.id, { email: "taken@example.test" });
    const unit = await scanIn();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await register(registerRequest({ email: "taken@example.test" }))).status).toBe(409);
    }

    const blocked = await register(registerRequest());

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await stored(unit)).isRegistered).toBe(false);

    // Another unit is not held back by it.
    await scanIn();
    expect((await register(registerRequest({ username: "someone_new" }))).status).toBe(200);
  });
});

describe("a unit that has not registered", () => {
  it("is signed out as far as every other route can tell", async () => {
    await scanIn();

    expect((await readSettings()).status).toBe(401);
  });

  it("cannot sign in with a password, even if the row has one", async () => {
    const building = await createBuilding();
    await createUnit(building.id, {
      isRegistered: false,
      username: "left_over",
      email: "left.over@example.test",
      passwordHash: await passwordHashFor(PASSWORD),
    });

    for (const username of ["left_over", "left.over@example.test"]) {
      const response = await tenantLogin(apiRequest("/api/auth/tenant", { body: { username, password: PASSWORD } }));
      expect(response.status).toBe(401);
    }
    expect(await prisma.session.count()).toBe(0);
  });
});
