import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as tenantLogin } from "@/app/api/auth/tenant/route";
import { GET as qrSignIn } from "@/app/auth/[token]/route";
import { getSession, sessionTokenHash } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { passwordChecks, passwordHashFor, cheapPasswordHashing } from "./helpers/accounts";
import { requestCookies } from "./helpers/cookies";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

const PASSWORD = "a-test-password";

async function createAdminWithPassword(overrides: Parameters<typeof createAdmin>[2] = {}) {
  const building = await createBuilding();
  // Cost 4 keeps the hash fast; the route only compares.
  return createAdmin("tenant_rep", building.id, { passwordHash: await bcrypt.hash(PASSWORD, 4), ...overrides });
}

const loginRequest = (email: string, password: string, ip?: string) =>
  apiRequest("/api/auth/admin", { body: { email, password }, ip });

describe("POST /api/auth/admin", () => {
  it("starts a session for the right password", async () => {
    const admin = await createAdminWithPassword();

    const response = await adminLogin(loginRequest(admin.email, PASSWORD));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, role: "tenant_rep" });
    expect(await getSession()).toMatchObject({ type: "admin", adminId: admin.id });
  });

  it("gives the same answer for a wrong password and an unknown email, and starts no session", async () => {
    const admin = await createAdminWithPassword();

    const wrongPassword = await adminLogin(loginRequest(admin.email, "not-the-password"));
    const unknownEmail = await adminLogin(loginRequest("nobody@example.test", PASSWORD));

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(await unknownEmail.json()).toEqual(await wrongPassword.json());
    expect(requestCookies.has(COOKIE_NAME)).toBe(false);
    expect(await prisma.session.count()).toBe(0);
  });

  it("finds the admin however the address is typed", async () => {
    const admin = await createAdminWithPassword({ email: "rep@example.test" });

    for (const typed of ["rep@example.test", "Rep@Example.TEST", "  REP@EXAMPLE.TEST "]) {
      const response = await adminLogin(loginRequest(typed, PASSWORD));
      expect(response.status, typed).toBe(200);
      expect(await getSession()).toMatchObject({ adminId: admin.id });
    }
  });

  // Skipping the check for an unknown address would answer sooner, which tells the caller
  // that no admin has it.
  it("checks one password whether or not an admin has the address", async () => {
    const admin = await createAdminWithPassword();

    await adminLogin(loginRequest(admin.email, "not-the-password"));
    expect(passwordChecks()).toBe(1);

    await adminLogin(loginRequest("nobody@example.test", "not-the-password"));
    expect(passwordChecks()).toBe(2);
  });

  it.each([
    ["no password", { email: "rep@example.test" }],
    ["an address that is not text", { email: { address: "rep@example.test" }, password: PASSWORD }],
    ["a password that is not text", { email: "rep@example.test", password: 12345678 }],
    ["a password of more than 1024 characters", { email: "rep@example.test", password: "p".repeat(1025) }],
  ])("answers %s with 400", async (_case, body) => {
    await createAdminWithPassword({ email: "rep@example.test" });

    const response = await adminLogin(apiRequest("/api/auth/admin", { body }));

    expect(response.status).toBe(400);
    expect(await prisma.session.count()).toBe(0);
  });

  it("refuses the eleventh attempt from one address, even with the right password", async () => {
    const admin = await createAdminWithPassword();
    const ip = "203.0.113.30";
    for (let attempt = 0; attempt < 10; attempt++) {
      await adminLogin(loginRequest("nobody@example.test", "guess", ip));
    }

    const blocked = await adminLogin(loginRequest(admin.email, PASSWORD, ip));
    const elsewhere = await adminLogin(loginRequest(admin.email, PASSWORD, "203.0.113.31"));

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(elsewhere.status).toBe(200);
  });
});

describe("POST /api/auth/tenant", () => {
  const signIn = (username: unknown, password: unknown, ip?: string) =>
    tenantLogin(apiRequest("/api/auth/tenant", { body: { username, password }, ip }));

  async function createUnitWithPassword(overrides: Parameters<typeof createUnit>[1] = {}) {
    const building = await createBuilding();
    return createUnit(building.id, {
      username: "maria_l",
      email: "maria@example.test",
      passwordHash: await passwordHashFor(PASSWORD),
      ...overrides,
    });
  }

  it.each(["maria_l", "MARIA_L", "maria@example.test", "Maria@Example.Test"])("signs a unit in as %s", async (typed) => {
    const unit = await createUnitWithPassword();

    const response = await signIn(typed, PASSWORD);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id });
  });

  it("signs an admin in by email, typed in any letter case", async () => {
    const admin = await createAdminWithPassword({ email: "rep@example.test" });

    const response = await signIn("Rep@Example.Test", PASSWORD);

    expect(response.status).toBe(200);
    expect(await getSession()).toMatchObject({ type: "admin", adminId: admin.id });
  });

  it("lets the password decide when one address belongs to a unit and to an admin", async () => {
    const unit = await createUnitWithPassword({ email: "both@example.test" });
    const admin = await createAdminWithPassword({
      email: "both@example.test",
      passwordHash: await passwordHashFor("the-admin-password"),
    });

    await signIn("both@example.test", PASSWORD);
    expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id });

    await signIn("both@example.test", "the-admin-password");
    expect(await getSession()).toMatchObject({ type: "admin", adminId: admin.id });
  });

  it("gives the same answer for a wrong password, an unknown username and an unknown address", async () => {
    await createUnitWithPassword();

    const answers = [
      await signIn("maria_l", "not-the-password"),
      await signIn("maria@example.test", "not-the-password"),
      await signIn("nobody_here", PASSWORD),
      await signIn("nobody@example.test", PASSWORD),
    ];

    const bodies = await Promise.all(answers.map((answer) => answer.json()));
    expect(answers.map((answer) => answer.status)).toEqual([401, 401, 401, 401]);
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(requestCookies.has(COOKIE_NAME)).toBe(false);
    expect(await prisma.session.count()).toBe(0);
  });

  // One check for a username, two for an address (it may be a unit's and an admin's),
  // whether or not anything was found: the time taken says nothing about which accounts exist.
  it("checks as many passwords for an account that does not exist as for one that does", async () => {
    await createUnitWithPassword();

    await signIn("maria_l", "not-the-password");
    expect(passwordChecks()).toBe(1);
    await signIn("nobody_here", "not-the-password");
    expect(passwordChecks()).toBe(2);

    await signIn("maria@example.test", "not-the-password");
    expect(passwordChecks()).toBe(4);
    await signIn("nobody@example.test", "not-the-password");
    expect(passwordChecks()).toBe(6);
  });

  it.each([
    ["no username", undefined, PASSWORD],
    ["a username that is not text", ["maria_l"], PASSWORD],
    ["no password", "maria_l", undefined],
    ["a password that is not text", "maria_l", 12345678],
    ["a username of more than 320 characters", "m".repeat(321), PASSWORD],
  ])("answers %s with 400", async (_case, username, password) => {
    await createUnitWithPassword();

    const response = await signIn(username, password);

    expect(response.status).toBe(400);
    expect(await prisma.session.count()).toBe(0);
  });

  it("refuses the eleventh attempt from one address, even with the right password", async () => {
    await createUnitWithPassword();
    const ip = "203.0.113.40";
    for (let attempt = 0; attempt < 10; attempt++) await signIn("nobody_here", "guess", ip);

    const blocked = await signIn("maria_l", PASSWORD, ip);
    const elsewhere = await signIn("maria_l", PASSWORD, "203.0.113.41");

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(elsewhere.status).toBe(200);
  });
});

describe("POST /api/auth/logout", () => {
  it("ends the session on the server, not only in the browser", async () => {
    const building = await createBuilding();
    const token = await signInAsUnit(await createUnit(building.id));

    await logout();

    expect(requestCookies.has(COOKIE_NAME)).toBe(false);
    expect(await prisma.session.count({ where: { tokenHash: sessionTokenHash(token) } })).toBe(0);
  });
});

describe("GET /auth/[token]", () => {
  const scan = (token: string) => qrSignIn(apiRequest(`/auth/${token}`), { params: Promise.resolve({ token }) });

  it("signs a registered unit in and sends it to the dashboard", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);

    const response = await scan(unit.qrToken);

    expect(response.headers.get("location")).toBe("http://localhost:3000/dashboard");
    const cookie = response.cookies.get(COOKIE_NAME);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    requestCookies.set(COOKIE_NAME, cookie!.value);
    expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id });
  });

  it("sends a unit that has not registered yet to the registration page", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { isRegistered: false });

    const response = await scan(unit.qrToken);

    expect(response.headers.get("location")).toBe("http://localhost:3000/register");
  });

  it("starts no session for a code that matches no unit", async () => {
    const response = await scan("0".repeat(32));

    expect(response.headers.get("location")).toBe("http://localhost:3000/auth/invalid");
    expect(response.cookies.get(COOKIE_NAME)).toBeUndefined();
    expect(await prisma.session.count()).toBe(0);
  });
});

describe("POST /api/admin/units/[id]/rotate", () => {
  const rotate = (unitId: string) =>
    rotateQrCode(apiRequest(`/api/admin/units/${unitId}/rotate`, { method: "POST" }), {
      params: Promise.resolve({ id: unitId }),
    });

  it("lets the tenant rep replace a unit's code, which signs the unit out", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const unitSession = await signInAsUnit(unit);
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    const response = await rotate(unit.id);

    expect(response.status).toBe(200);
    const { qrToken } = await response.json();
    expect(qrToken).not.toBe(unit.qrToken);
    expect(await prisma.unit.findUnique({ where: { qrToken: unit.qrToken } })).toBeNull();
    expect(await prisma.session.count({ where: { tokenHash: sessionTokenHash(unitSession) } })).toBe(0);
  });

  // The dialog tells the tenant rep that rotating resets the registration. It is what makes
  // a new code safe to hand to the next tenant: the one who moved out keeps nothing that works.
  it("resets the registration: the old username, address and password stop working", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, {
      label: "3B",
      firstName: "Maria",
      lastName: "Lopez",
      email: "maria@example.test",
      username: "maria_l",
      phone: "(212) 555-0100",
      passwordHash: await passwordHashFor(PASSWORD),
      language: "es",
      notifyComments: false,
    });
    await prisma.passwordResetToken.create({
      data: { tokenHash: "a".repeat(64), unitId: unit.id, expiresAt: new Date(Date.now() + 60_000) },
    });
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    const response = await rotate(unit.id);

    expect(response.status).toBe(200);
    const { qrToken } = await response.json();
    expect(await prisma.unit.findUnique({ where: { id: unit.id } })).toMatchObject({
      label: "3B",
      qrToken,
      isRegistered: false,
      firstName: null,
      lastName: null,
      email: null,
      username: null,
      phone: null,
      passwordHash: null,
      language: "en",
      notifyNewPosts: true,
      notifyComments: true,
      notifyStatusChange: true,
      notifyBulletins: true,
    });
    // A reset link sent before the rotation must not bring the old tenant back.
    expect(await prisma.passwordResetToken.count()).toBe(0);

    signOut();
    for (const username of ["maria_l", "maria@example.test"]) {
      const login = await tenantLogin(apiRequest("/api/auth/tenant", { body: { username, password: PASSWORD } }));
      expect(login.status, username).toBe(401);
    }

    // The next tenant scans the new code and registers from the start.
    const scan = await qrSignIn(apiRequest(`/auth/${qrToken}`), { params: Promise.resolve({ token: qrToken }) });
    expect(scan.headers.get("location")).toBe("http://localhost:3000/register");
  });

  it("frees the old tenant's username and address for someone else", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { email: "maria@example.test", username: "maria_l" });
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    await rotate(unit.id);

    await expect(createUnit(building.id, { email: "maria@example.test", username: "maria_l" })).resolves.toBeTruthy();
  });

  it("hides the units of another building from a tenant rep", async () => {
    const [building, other] = [await createBuilding(), await createBuilding()];
    const unit = await createUnit(other.id);
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    const response = await rotate(unit.id);

    expect(response.status).toBe(404);
    expect(await prisma.unit.findUnique({ where: { id: unit.id } })).toMatchObject({ qrToken: unit.qrToken });
  });

  it.each([
    ["a management rep", "mgmt_rep", 403],
    ["a unit", "unit", 401],
    ["an anonymous caller", "anonymous", 401],
  ] as const)("refuses %s", async (_who, role, status) => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    if (role === "mgmt_rep") await signInAsAdmin(await createAdmin(role, building.id));
    if (role === "unit") await signInAsUnit(unit);

    const response = await rotate(unit.id);

    expect(response.status).toBe(status);
    expect(await prisma.unit.findUnique({ where: { id: unit.id } })).toMatchObject({ qrToken: unit.qrToken });
  });
});
