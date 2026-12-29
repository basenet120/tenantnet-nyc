import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adminNavItems } from "@/components/admin-nav";
import { systemNavItems } from "@/components/system-admin-nav";
import { appStrings } from "@/i18n/strings";
import {
  BUILT_IN_ROLES,
  NO_ROLE,
  PERMISSIONS,
  SYSTEM_ADMIN,
  builtInRole,
  can,
  holdsAll,
  isPermission,
  onTenantSide,
  permissionsFor,
  resolveRole,
  roleNameProblem,
  roleStamp,
  stampedRole,
  viewerFor,
  type AdminViewer,
  type Permission,
} from "@/lib/permissions";
import { ACCESS_UNTIL_READ } from "@/lib/use-admin-context";
import { accessFor } from "./helpers/viewers";

// The closed list of permissions, the three roles every installation has, and the wall
// between the two sides of a building. Nothing here touches the database: what the rules
// do with a viewer is in b7-rules.test.ts.

const ALL = Object.keys(PERMISSIONS) as Permission[];

// What a role on each side may hold, written out: a permission added later has to be added
// here by hand, on the side it is meant for.
const EITHER_SIDE: Permission[] = ["comment"];
const TENANT_SIDE_ONLY: Permission[] = [
  "post",
  "read_rep_posts",
  "moderate",
  "tenant_names",
  "door_codes",
  "manage_sections",
  "reports",
  "keep_vault",
  "audit_details",
  "mutual_aid",
  "public_page",
  "association",
  "assign_roles",
];
// On the tenant side, and held by no built-in role: closed sessions are a board's alone.
const DEFINED_ROLES_ONLY: Permission[] = ["board"];
// On the tenant side, held by the tenant rep and not by the system admin: whoever runs the
// platform takes no part in what tenants write to each other.
const NOT_THE_SYSTEM_ADMINS: Permission[] = ["messages"];
const SYSTEM_ADMIN_ONLY: Permission[] = ["manage_buildings", "define_roles"];

const viewer = (side: unknown, permissions: unknown, buildingId: string | null = "building"): AdminViewer =>
  ({ type: "admin", buildingId, side, permissions }) as AdminViewer;

describe("the list of permissions", () => {
  it("is exactly these, each on the side it is meant for", () => {
    expect([...ALL].sort()).toEqual([...EITHER_SIDE, ...TENANT_SIDE_ONLY, ...DEFINED_ROLES_ONLY, ...NOT_THE_SYSTEM_ADMINS, ...SYSTEM_ADMIN_ONLY].sort());
  });

  it("is short enough to read on one screen", () => {
    expect(ALL.length).toBeLessThanOrEqual(20);
  });

  it.each(ALL)("says in plain words what %s allows", (permission) => {
    const words = (appStrings as Record<string, string>)[`audit_value_permission_${permission}`];
    expect(words, `the string audit_value_permission_${permission}`).toBeTruthy();
    expect(words.length).toBeGreaterThan(15);
  });

  it("knows a permission from any other text", () => {
    expect(isPermission("moderate")).toBe(true);
    for (const text of ["Moderate", "moderate ", "", "everything", "*", "constructor", "__proto__", "toString", null, undefined, 1, ["moderate"]]) {
      expect(isPermission(text), String(text)).toBe(false);
    }
  });
});

describe("the three roles every installation has", () => {
  it("are the three there were before roles could be defined", () => {
    expect(Object.keys(BUILT_IN_ROLES).sort()).toEqual(["mgmt_rep", "system_admin", "tenant_rep"]);
  });

  it("a system admin holds every permission but a board's and a part in messages, on the tenant side", () => {
    expect(SYSTEM_ADMIN).toMatchObject({ key: "system_admin", id: null, side: "tenant" });
    expect([...SYSTEM_ADMIN.permissions].sort()).toEqual(ALL.filter((permission) => ![...DEFINED_ROLES_ONLY, ...NOT_THE_SYSTEM_ADMINS].includes(permission)).sort());
    expect(builtInRole("system_admin")).toEqual(SYSTEM_ADMIN);
  });

  it("a tenant rep holds everything a building has to give, and nothing of the platform", () => {
    const role = builtInRole("tenant_rep");
    expect(role).toMatchObject({ key: "tenant_rep", id: null, side: "tenant" });
    expect([...role.permissions].sort()).toEqual([...EITHER_SIDE, ...TENANT_SIDE_ONLY, ...NOT_THE_SYSTEM_ADMINS].sort());
  });

  it.each(DEFINED_ROLES_ONLY)("none of them holds %s", (permission) => {
    for (const key of ["system_admin", "tenant_rep", "mgmt_rep"] as const) expect(builtInRole(key).permissions).not.toContain(permission);
  });

  it("a management rep comments, and holds nothing else", () => {
    const role = builtInRole("mgmt_rep");
    expect(role).toMatchObject({ key: "mgmt_rep", id: null, side: "management" });
    expect(role.permissions).toEqual(["comment"]);
  });
});

describe("the wall between the two sides", () => {
  it("lets a role on the management side hold exactly one permission: to comment", () => {
    expect(permissionsFor("management")).toEqual(EITHER_SIDE);
  });

  it("lets a role on the tenant side hold everything of a building, and nothing of the platform", () => {
    expect([...permissionsFor("tenant")].sort()).toEqual([...EITHER_SIDE, ...TENANT_SIDE_ONLY, ...DEFINED_ROLES_ONLY, ...NOT_THE_SYSTEM_ADMINS].sort());
  });

  it("gives nobody a side but the two", () => {
    expect(permissionsFor("board" as never)).toEqual([]);
    expect(permissionsFor(undefined as never)).toEqual([]);
  });

  it.each([...TENANT_SIDE_ONLY, ...DEFINED_ROLES_ONLY, ...NOT_THE_SYSTEM_ADMINS])("refuses %s to a viewer on the management side, even one that carries it", (permission) => {
    expect(can(viewer("management", ALL), permission)).toBe(false);
    expect(can(viewer("tenant", ALL), permission)).toBe(true);
  });

  it.each(SYSTEM_ADMIN_ONLY)("refuses %s to a viewer on the management side, even one that carries it", (permission) => {
    expect(can(viewer("management", ALL), permission)).toBe(false);
  });

  it("checks the side before any permission", () => {
    expect(onTenantSide(viewer("tenant", []))).toBe(true);
    for (const side of ["management", "Tenant", "tenant ", "", "both", null, undefined, true, 1, ["tenant"], { side: "tenant" }]) {
      expect(onTenantSide(viewer(side, ALL)), String(side)).toBe(false);
      for (const permission of TENANT_SIDE_ONLY) expect(can(viewer(side, ALL), permission), `${String(side)} ${permission}`).toBe(false);
    }
  });

  it("a unit is not an admin of either side, and holds no permission", () => {
    const unit = { type: "unit", unitId: "unit", buildingId: "building", since: new Date(), side: "tenant", permissions: ALL } as never;
    expect(onTenantSide(unit)).toBe(false);
    for (const permission of ALL) expect(can(unit, permission)).toBe(false);
  });
});

describe("a viewer that is missing, malformed or carries what the code does not know", () => {
  it.each([
    ["no viewer", null],
    ["nothing", undefined],
    ["a viewer of another kind", { type: "visitor", side: "tenant", permissions: ALL }],
    ["no permissions", { type: "admin", side: "tenant" }],
    ["permissions that are not a list", { type: "admin", side: "tenant", permissions: "moderate" }],
    ["permissions as a set", { type: "admin", side: "tenant", permissions: new Set(ALL) }],
    ["permissions as an object", { type: "admin", side: "tenant", permissions: { moderate: true, includes: () => true } }],
    ["no side", { type: "admin", permissions: ALL }],
  ])("is given no permission: %s", (_, malformed) => {
    for (const permission of ALL) expect(can(malformed as never, permission)).toBe(false);
  });

  it("is refused a permission the code does not know, whatever it carries", () => {
    const carries = viewer("tenant", [...ALL, "sign_documents", "*", "constructor"]);
    for (const unknown of ["sign_documents", "*", "", "constructor", "__proto__", "hasOwnProperty", undefined, null]) {
      expect(can(carries, unknown as never), String(unknown)).toBe(false);
    }
  });

  it("holds all of a list only if it holds each, and a list it cannot read is not held", () => {
    const some = viewer("tenant", ["comment", "post"]);
    expect(holdsAll(some, ["comment"])).toBe(true);
    expect(holdsAll(some, ["comment", "post"])).toBe(true);
    expect(holdsAll(some, [])).toBe(true);
    expect(holdsAll(some, ["comment", "moderate"])).toBe(false);
    expect(holdsAll(some, ["comment", "sign_documents" as never])).toBe(false);
    expect(holdsAll(some, "comment" as never)).toBe(false);
    expect(holdsAll(some, undefined as never)).toBe(false);
  });
});

describe("the role a stored row stands for", () => {
  const stored = (fields: object) => ({ builtIn: null, role: { id: "role-1", name: "Secretary", side: "tenant", permissions: ["comment", "post"], ...fields } });

  it("is the built-in role a row names", () => {
    expect(resolveRole({ builtIn: "tenant_rep", role: null })).toEqual(builtInRole("tenant_rep"));
    expect(resolveRole({ builtIn: "mgmt_rep", role: null })).toEqual(builtInRole("mgmt_rep"));
  });

  it("is the defined role a row points at, with the permissions that role's side may hold", () => {
    expect(resolveRole(stored({}))).toEqual({ key: null, id: "role-1", name: "Secretary", side: "tenant", permissions: ["comment", "post"] });
    expect(resolveRole(stored({ side: "management", permissions: ALL }))).toEqual({ key: null, id: "role-1", name: "Secretary", side: "management", permissions: ["comment"] });
  });

  it("never gives a defined role what belongs to the system admin alone", () => {
    expect(resolveRole(stored({ permissions: ALL })).permissions.filter((permission) => SYSTEM_ADMIN_ONLY.includes(permission))).toEqual([]);
  });

  it("drops what the code does not know, and a permission named twice", () => {
    expect(resolveRole(stored({ permissions: ["comment", "sign_documents", "comment", 7, null, "*", "post"] })).permissions).toEqual(["comment", "post"]);
  });

  it("no membership row cannot name the system admin's role", () => {
    expect(resolveRole({ builtIn: "system_admin", role: null })).toEqual(NO_ROLE);
  });

  it.each([
    ["no row", null],
    ["nothing", undefined],
    ["a row that names neither", { builtIn: null, role: null }],
    ["a built-in role the code does not know", { builtIn: "board_member", role: null }],
    ["a built-in role that is not text", { builtIn: 7, role: null }],
    ["a role with a side the code does not know", stored({ side: "board", permissions: ALL })],
    ["a role with no side", stored({ side: undefined, permissions: ALL })],
  ])("is the least there is for %s", (_, row) => {
    const role = resolveRole(row as never);
    expect(role.side).toBe("management");
    expect(role.permissions).toEqual([]);
    expect(role.key).toBeNull();
  });

  it("is a role with no permissions when the stored permissions are not a list", () => {
    for (const permissions of [null, undefined, "moderate", { moderate: true }, 7]) {
      expect(resolveRole(stored({ permissions })).permissions).toEqual([]);
    }
  });

  it("has no permissions and is on the management side when there is none", () => {
    expect(NO_ROLE).toEqual({ key: null, id: null, name: "", side: "management", permissions: [] });
  });

  it("makes a viewer of a role and a building", () => {
    expect(viewerFor(builtInRole("mgmt_rep"), "building-1")).toEqual({ type: "admin", buildingId: "building-1", side: "management", permissions: ["comment"] });
    expect(viewerFor(SYSTEM_ADMIN, null)).toMatchObject({ type: "admin", buildingId: null, side: "tenant" });
  });
});

describe("how a role is written into a record that outlives it", () => {
  it("is the key of a built-in role, as before roles could be defined", () => {
    expect(roleStamp(builtInRole("tenant_rep"))).toBe("tenant_rep");
    expect(roleStamp(SYSTEM_ADMIN)).toBe("system_admin");
    expect(roleStamp(builtInRole("mgmt_rep"))).toBe("mgmt_rep");
  });

  it("is the name of a defined role as it was at that moment", () => {
    expect(roleStamp({ key: null, name: "Building Secretary" })).toBe("Building Secretary");
  });

  it("reads back as a built-in role, as the name of a defined one, or as nothing known", () => {
    expect(stampedRole("tenant_rep")).toEqual({ key: "tenant_rep", name: "" });
    expect(stampedRole("Building Secretary")).toEqual({ key: null, name: "Building Secretary" });
    // A code from a later version, or from before: no name is made of it.
    expect(stampedRole("board_member")).toEqual({ key: null, name: "" });
    expect(stampedRole("")).toEqual({ key: null, name: "" });
  });

  it.each(["tenant_rep", "mgmt_rep", "system_admin", "treasurer", "board_member", "unit", "unknown", "a", "role_2"])("a defined role cannot be named like a code: %s", (name) => {
    expect(roleNameProblem(name)).toBeTruthy();
  });

  it.each(["Tenant Rep", "tenant rep", " Management Rep ", "SYSTEM ADMIN", "System admin"])("a defined role cannot take the name of a built-in one: %s", (name) => {
    expect(roleNameProblem(name)).toBeTruthy();
  });

  it.each([["nothing", ""], ["spaces", "   "], ["a name that is too long", `S${"e".repeat(60)}`], ["a line break", "Secretary\nTenant Rep"], ["a NUL character", "Secret\0ary"], ["a number", 7], ["no name", undefined], ["an email address", "Rita.Rep@example.test"], ["a name with an address in it", "Ask rita@example.test"]])(
    "a defined role cannot be named %s",
    (_, name) => {
      expect(roleNameProblem(name)).toBeTruthy();
    },
  );

  it.each(["Secretary", "Building Secretary", "Comité de vivienda", "住户委员会", "Property manager (read-only)", "Co-chair"])("a defined role can be named %s", (name) => {
    expect(roleNameProblem(name)).toBeNull();
  });
});

describe("the navigation a page draws before the browser has read who is looking", () => {
  // Four admin pages are drawn in the browser. The server sends their frame to whoever asks
  // for the address, a management rep and a visitor with no session included, before the
  // page knows who that is. Neither of the two links that came with roles is in that frame.
  const hrefs = (items: { href: string }[]) => items.map((item) => item.href);

  it("is a building's as it was before roles could be given: no link to the page where they are", () => {
    expect(hrefs(adminNavItems(ACCESS_UNTIL_READ))).toEqual(["/admin", "/admin/units", "/admin/moderation", "/admin/notifications", "/audit-log", "/reports", "/vault"]);
    // Once the page has read that its reader gives roles, the link is there.
    expect(hrefs(adminNavItems(accessFor("tenant_rep")))).toContain("/admin/admins");
  });

  it("links to the page where roles are defined only for a reader known to define them", () => {
    const before = ["/admin/system", "/admin/system/buildings", "/admin/system/signups", "/audit-log"];

    expect(hrefs(systemNavItems(ACCESS_UNTIL_READ))).toEqual(before);
    for (const reader of [null, accessFor("unit"), accessFor("mgmt_rep"), accessFor("tenant_rep")]) expect(hrefs(systemNavItems(reader))).toEqual(before);
    expect(hrefs(systemNavItems(accessFor("system_admin")))).toEqual(["/admin/system", "/admin/system/buildings", "/admin/system/signups", "/admin/system/roles", "/audit-log"]);
  });
});

describe("the code outside this list", () => {
  /** Every TypeScript file under `folder`, but for what Prisma generates. */
  function sources(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return path === join("src", "generated") ? [] : sources(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  // Nothing decides by what a role is called: a rule asks for a permission, and the one
  // file that says what the three built-in roles hold is the one that may name them.
  it("never names one of the three built-in roles: it asks for a permission", () => {
    const named = [...sources("src"), ...sources("prisma"), ...sources("scripts")]
      .filter((path) => path !== join("src", "lib", "permissions.ts"))
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .flatMap((line, index) => (/["'`](tenant_rep|mgmt_rep|system_admin)["'`]/.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [])),
      );

    expect(named).toEqual([]);
  });

  it("words every value of the admin log under a code that no defined role can be named", () => {
    const codes = Object.keys(appStrings).flatMap((key) => (key.startsWith("audit_value_") ? [key.slice("audit_value_".length)] : []));

    expect(codes.length).toBeGreaterThan(20);
    for (const code of codes) expect(roleNameProblem(code), code).toBeTruthy();
  });
});
