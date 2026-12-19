import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as qrSignIn } from "@/app/auth/[token]/route";
import { getSession } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { requestCookies } from "./helpers/cookies";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

const PASSWORD = "a-test-password";

async function createAdminWithPassword() {
  const building = await createBuilding();
  // Cost 4 keeps the hash fast; the route only compares.
  return createAdmin("tenant_rep", building.id, { passwordHash: await bcrypt.hash(PASSWORD, 4) });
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

describe("POST /api/auth/logout", () => {
  it("ends the session on the server, not only in the browser", async () => {
    const building = await createBuilding();
    const token = await signInAsUnit(await createUnit(building.id));

    await logout();

    expect(requestCookies.has(COOKIE_NAME)).toBe(false);
    expect(await prisma.session.count({ where: { token } })).toBe(0);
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
    expect(await prisma.session.count({ where: { token: unitSession } })).toBe(0);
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
