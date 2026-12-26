import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  accountTag,
  createAdminSession,
  createUnitSession,
  deleteExpiredSessions,
  getRegisteringUnit,
  getSession,
  requireAdmin,
  requireAnyAdmin,
  requireBuildingAdmin,
  requireSystemAdmin,
  requireTenantRep,
  requireUnit,
  sessionTokenHash,
} from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { requestCookies } from "./helpers/cookies";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

describe("getSession", () => {
  it("is null without a session cookie", async () => {
    expect(await getSession()).toBeNull();
  });

  it("is null for a token that belongs to no session", async () => {
    requestCookies.set(COOKIE_NAME, "f".repeat(64));

    expect(await getSession()).toBeNull();
  });

  it("is null once the session has expired", async () => {
    const building = await createBuilding();
    const token = await signInAsUnit(await createUnit(building.id));
    await prisma.session.update({ where: { tokenHash: sessionTokenHash(token) }, data: { expiresAt: new Date(Date.now() - 1000) } });

    expect(await getSession()).toBeNull();
  });

  it("describes a unit by its label, its building and the date of its door code, and nothing more", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { label: "3B", passwordHash: "a-hash", email: "tenant@example.test" });
    await signInAsUnit(unit);

    expect(await getSession()).toEqual({
      type: "unit",
      unitId: unit.id,
      unitLabel: "3B",
      buildingId: building.id,
      isRegistered: true,
      // When the account that is signed in began: what is its alone is its own from then on.
      since: unit.qrTokenCreatedAt,
    });
  });

  // Scanning a door code starts a session before anyone has registered. Until the unit has
  // an account, that session opens the registration form and nothing else.
  it("is null for a unit that has not registered yet", async () => {
    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id, { isRegistered: false }));

    expect(await getSession()).toBeNull();
    await expect(requireUnit()).rejects.toThrow("Unauthorized");
  });

  it.each(["tenant_rep", "mgmt_rep"] as const)("ties a %s to its own building", async (role) => {
    const building = await createBuilding();
    const admin = await createAdmin(role, building.id, { name: "Sam" });
    await signInAsAdmin(admin);

    expect(await getSession()).toEqual({
      type: "admin",
      adminId: admin.id,
      email: admin.email,
      role,
      buildingId: building.id,
      name: "Sam",
      // What the rules read of a role: the side it is on and what it holds.
      side: adminViewer(role, building.id).side,
      permissions: adminViewer(role, building.id).permissions,
    });
  });

  // admins.building_id is set to null when a building is deleted. Code that scopes by
  // building reads a missing building id as "every building", so such an admin gets no session.
  it.each(["tenant_rep", "mgmt_rep"] as const)("is null for a %s whose building is gone", async (role) => {
    await signInAsAdmin(await createAdmin(role, null));

    expect(await getSession()).toBeNull();
  });

  it("gives a system admin no building until it switches to one", async () => {
    const building = await createBuilding();
    const admin = await createAdmin("system_admin", null);

    await signInAsAdmin(admin);
    expect(await getSession()).toMatchObject({ role: "system_admin", buildingId: null });

    await signInAsAdmin(admin, building.id);
    expect(await getSession()).toMatchObject({ role: "system_admin", buildingId: building.id });
  });
});

describe("getRegisteringUnit", () => {
  it("gives the registration flow a unit that has not registered yet", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { label: "2C", isRegistered: false });
    await signInAsUnit(unit);

    expect(await getRegisteringUnit()).toEqual({ unitId: unit.id, unitLabel: "2C", isRegistered: false });
  });

  it("says so when the unit has already registered", async () => {
    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id));

    expect(await getRegisteringUnit()).toMatchObject({ isRegistered: true });
  });

  it("is null without a session, for an admin, and once the session has expired", async () => {
    const building = await createBuilding();
    expect(await getRegisteringUnit()).toBeNull();

    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    expect(await getRegisteringUnit()).toBeNull();

    const token = await signInAsUnit(await createUnit(building.id, { isRegistered: false }));
    await prisma.session.update({ where: { tokenHash: sessionTokenHash(token) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await getRegisteringUnit()).toBeNull();
  });
});

// Whoever reads the table (a backup, a database console, a query that leaks) must not be
// able to use what it holds: the cookie has the token, and the row a SHA-256 of it.
describe("what a session's row keeps of its token", () => {
  const rowsKept = () => prisma.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT * FROM sessions`);

  it.each(["a unit", "an admin"])("is not the token of %s, and signs nobody in", async (who) => {
    const building = await createBuilding();
    const token =
      who === "a unit" ? await signInAsUnit(await createUnit(building.id)) : await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    expect(await getSession()).not.toBeNull();

    const [row] = await rowsKept();
    const kept = Object.values(row).filter((value): value is string => typeof value === "string");
    expect(kept).not.toContain(token);
    expect(kept).toContain(createHash("sha256").update(token).digest("hex"));
    for (const value of kept) {
      requestCookies.set(COOKIE_NAME, value);
      expect(await getSession()).toBeNull();
      expect(await getRegisteringUnit()).toBeNull();
      expect(await accountTag()).toBeNull();
    }
  });
});

describe("expired sessions", () => {
  const expire = (token: string) =>
    prisma.session.update({ where: { tokenHash: sessionTokenHash(token) }, data: { expiresAt: new Date(Date.now() - 1000) } });

  it("are deleted by deleteExpiredSessions, which leaves live ones alone", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const expired = await createUnitSession(unit.id, building.id);
    const live = await createUnitSession(unit.id, building.id);
    await expire(expired);

    expect(await deleteExpiredSessions()).toBe(1);

    expect((await prisma.session.findMany()).map((session) => session.tokenHash)).toEqual([sessionTokenHash(live)]);
  });

  it.each(["a unit", "an admin"])("are deleted whenever %s signs in, whoever they belonged to", async (who) => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const admin = await createAdmin("tenant_rep", building.id);
    const live = await createUnitSession(unit.id, building.id);
    await expire(await createUnitSession(unit.id, building.id));
    await expire(await createAdminSession(admin.id, building.id));

    const fresh =
      who === "a unit" ? await createUnitSession(unit.id, building.id) : await createAdminSession(admin.id, building.id);

    const kept = (await prisma.session.findMany()).map((session) => session.tokenHash);
    expect(kept.sort()).toEqual([live, fresh].map(sessionTokenHash).sort());
  });
});

const ROLES = ["anonymous", "unit", "tenant_rep", "mgmt_rep", "system_admin"] as const;
type Role = (typeof ROLES)[number];

async function signInAs(role: Role, buildingId: string) {
  if (role === "anonymous") return;
  if (role === "unit") return signInAsUnit(await createUnit(buildingId));
  return signInAsAdmin(await createAdmin(role, role === "system_admin" ? null : buildingId));
}

describe.each<[string, () => Promise<unknown>, Role[]]>([
  ["requireUnit", requireUnit, ["unit"]],
  ["requireAdmin", requireAdmin, ["tenant_rep", "mgmt_rep", "system_admin"]],
  ["requireAnyAdmin", requireAnyAdmin, ["tenant_rep", "mgmt_rep", "system_admin"]],
  ["requireTenantRep", requireTenantRep, ["tenant_rep", "system_admin"]],
  ["requireSystemAdmin", requireSystemAdmin, ["system_admin"]],
])("%s", (_name, guard, allowed) => {
  it.each(ROLES.map((role) => [allowed.includes(role) ? "lets in" : "refuses", role] as const))(
    "%s %s",
    async (_verdict, role) => {
      const building = await createBuilding();
      await signInAs(role, building.id);

      if (allowed.includes(role)) {
        await expect(guard()).resolves.toBeTruthy();
      } else {
        await expect(guard()).rejects.toThrow("Unauthorized");
      }
    },
  );
});

describe("requireBuildingAdmin", () => {
  it("lets in the building's own tenant rep", async () => {
    const building = await createBuilding();
    await signInAs("tenant_rep", building.id);

    await expect(requireBuildingAdmin(building.id)).resolves.toMatchObject({ role: "tenant_rep" });
  });

  it("lets in a system admin, whichever building it is looking at", async () => {
    const [building, other] = [await createBuilding(), await createBuilding()];
    await signInAsAdmin(await createAdmin("system_admin", null), other.id);

    await expect(requireBuildingAdmin(building.id)).resolves.toMatchObject({ role: "system_admin" });
  });

  it("refuses the tenant rep of another building", async () => {
    const [building, other] = [await createBuilding(), await createBuilding()];
    await signInAs("tenant_rep", other.id);

    await expect(requireBuildingAdmin(building.id)).rejects.toThrow("Unauthorized");
  });

  it.each(["anonymous", "unit", "mgmt_rep"] as const)("refuses %s of the same building", async (role) => {
    const building = await createBuilding();
    await signInAs(role, building.id);

    await expect(requireBuildingAdmin(building.id)).rejects.toThrow("Unauthorized");
  });
});
