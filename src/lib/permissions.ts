// Roles, and what each may do: the one place where a role is defined.
//
// 1. A PERMISSION is one thing an admin account may do in a building. The list below is
//    closed: nothing outside it grants anything, and a rule or a route asks for one of them
//    by name with can(). Each is worded for people by the string
//    "audit_value_permission_<code>" among the app's strings.
// 2. A ROLE is a name and a set of permissions. Three are built in and cannot be changed:
//    the system admin, the tenant rep and the management rep. A system admin defines others
//    (the table `roles`); whoever holds "assign_roles" gives an admin account one of them in
//    a building (the table `admin_memberships`).
// 3. THE WALL. Every role is on one side of a building: the tenant side, or the management
//    side, which is the landlord's, the party tenants organize against. A role on the
//    management side holds nothing that reaches what tenants keep from management, whoever
//    defines it and however: permissionsFor() does not offer it, resolveRole() does not
//    read it from a stored row, can() does not grant it to a viewer that carries it, and
//    the database refuses to store it (CHECK "roles_management_side"). The side of a role
//    never changes.
// 4. FAIL CLOSED. A viewer, a role or a stored row that is missing, malformed or names
//    something this code does not know is the least there is: the management side, with no
//    permissions.
//
// To add a permission for a new feature: one entry in PERMISSIONS (who may hold it, and
// which built-in roles do), its string, and can(viewer, "<code>") where it is asked for.
// CLAUDE.md, "Roles and permissions", has the rest.
//
// No other file asks whether a role is called "tenant_rep" or "mgmt_rep". This file
// imports nothing, so the browser reads it too (the navigation, the forms).

/** The two sides of a building. */
export type RoleSide = "tenant" | "management";

/** The roles every installation has. Their permissions are in PERMISSIONS, under `builtIn`. */
export const BUILT_IN_ROLES = {
  /** The platform's own operator: belongs to no building, and holds everything but "board" and "messages" in the one it has entered. */
  system_admin: { side: "tenant" },
  tenant_rep: { side: "tenant" },
  mgmt_rep: { side: "management" },
} as const satisfies Record<string, { side: RoleSide }>;

export type BuiltInRole = keyof typeof BUILT_IN_ROLES;

type Holder =
  /** A role on either side of a building. */
  | "either side"
  /** A role on the tenant side only: it reaches what tenants keep from management. */
  | "tenant side"
  /** The system admin alone: it is not a building's to give. */
  | "system admin";

/**
 * Every permission there is. `holds` says which roles may hold it at all, `builtIn` which
 * of the three built-in roles do.
 */
export const PERMISSIONS = {
  /** Comment on the posts it can read, with photos. */
  comment: { holds: "either side", builtIn: ["system_admin", "tenant_rep", "mgmt_rep"] },
  /** Write posts and bulletins for the whole building. */
  post: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Read the posts tenants write for the tenant rep only, and write at that level. */
  read_rep_posts: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Pin posts, set the status of an issue, delete posts and comments. */
  moderate: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** See tenants' first names, and which units have registered. */
  tenant_names: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** See and print door codes, and replace one, which ends that household's account. */
  door_codes: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Add and change sections, and mark one tenant-only or mutual aid. */
  manage_sections: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Send reports in the building's name; read, mark and group every report sent from it. */
  reports: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Read every document of the building, add and delete them, choose who reads each. */
  keep_vault: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** See every detail of the admin log, including which unit a restricted entry concerns. */
  audit_details: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Read the skills directory and the list of local resources, remove an entry, keep the list. */
  mutual_aid: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Open and close the building's public page, which anyone can read. */
  public_page: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Call meetings, publish their minutes, put motions to a vote and close them, set the voting rules, record offices and committees. */
  association: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /**
   * Sit on a co-op's or condo's board: call and read closed sessions, enter what each unit's
   * vote weighs and the building's figures. No built-in role holds it, not even the system
   * admin's: closed sessions are for board members only. Giving it: mayGive() in
   * ./role-assignment.ts.
   */
  board: { holds: "tenant side", builtIn: [] },
  /**
   * Take part in messages: write to a unit and be written to by one. Not the system admin's:
   * whoever runs the platform is no tenant's counterpart. It gives and takes away a role that
   * holds this all the same: mayGive() in ./role-assignment.ts.
   */
  messages: { holds: "tenant side", builtIn: ["tenant_rep"] },
  /** Give admin accounts a role in the building, change it or take it away. */
  assign_roles: { holds: "tenant side", builtIn: ["system_admin", "tenant_rep"] },
  /** Onboard buildings, review signup requests, enter any building. */
  manage_buildings: { holds: "system admin", builtIn: ["system_admin"] },
  /** Define roles: create, change and remove them. */
  define_roles: { holds: "system admin", builtIn: ["system_admin"] },
} as const satisfies Record<string, { holds: Holder; builtIn: readonly BuiltInRole[] }>;

export type Permission = keyof typeof PERMISSIONS;

const ALL = Object.keys(PERMISSIONS) as Permission[];

/** Whether `value` is one of the permissions: text from a request or a stored row is never taken for one otherwise. */
export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && Object.hasOwn(PERMISSIONS, value);
}

/**
 * THE WALL, as a list: what a role a system admin defines may hold on each side. The
 * management side: what a role on either side may hold, and nothing else. The tenant side:
 * that, and what reaches tenants' own content. Neither: what is the system admin's alone.
 */
export function permissionsFor(side: RoleSide): Permission[] {
  if (side === "tenant") return ALL.filter((permission) => PERMISSIONS[permission].holds !== "system admin");
  if (side === "management") return ALL.filter((permission) => PERMISSIONS[permission].holds === "either side");
  return [];
}

// ─── Roles ───────────────────────────────────────────────

/** A role as the code reads it: which one it is, its side and what it holds. */
export type Role = {
  /** The key of a built-in role. Null for a role a system admin defined. */
  key: BuiltInRole | null;
  /** The id of a role a system admin defined. Null for a built-in role. */
  id: string | null;
  /** The name a system admin gave it. Empty for a built-in role, whose name is the string "role_<key>". */
  name: string;
  side: RoleSide;
  permissions: readonly Permission[];
};

/** Which role it is, without what it holds: what a page or a record needs to name it. */
export type RoleName = Pick<Role, "key" | "name">;

/** One of the three built-in roles. */
export function builtInRole(key: BuiltInRole): Role {
  return {
    key,
    id: null,
    name: "",
    side: BUILT_IN_ROLES[key].side,
    permissions: ALL.filter((permission) => (PERMISSIONS[permission].builtIn as readonly string[]).includes(key)),
  };
}

export const SYSTEM_ADMIN: Role = builtInRole("system_admin");

/** No role at all: the least there is. */
export const NO_ROLE: Role = { key: null, id: null, name: "", side: "management", permissions: [] };

/** The built-in roles an admin account can be given in a building. The system admin's is not one of them. */
export const BUILDING_ROLES = ["tenant_rep", "mgmt_rep"] as const satisfies readonly BuiltInRole[];
export type BuildingRole = (typeof BUILDING_ROLES)[number];

// The two by name, for the code that gives one: onboarding makes the first tenant rep of a
// building, and the invitation on a building's admin page makes a management rep.
export const TENANT_REP: BuildingRole = "tenant_rep";
export const MANAGEMENT_REP: BuildingRole = "mgmt_rep";

export function isBuildingRole(value: unknown): value is BuildingRole {
  return typeof value === "string" && (BUILDING_ROLES as readonly string[]).includes(value);
}

const isSide = (value: unknown): value is RoleSide => value === "tenant" || value === "management";

/** What is read of a membership to know the role it stands for. */
export type StoredRole = {
  builtIn: string | null;
  role: { id: string; name: string; side: string; permissions: unknown } | null;
};

/**
 * The role a membership stands for: the built-in role it names, or the defined role it
 * points at, with the permissions that role's side may hold and no others. A row that is
 * missing, names a role this code does not know or has a side it does not know is NO_ROLE.
 */
export function resolveRole(stored: StoredRole | null | undefined): Role {
  if (!stored) return NO_ROLE;
  if (stored.builtIn !== null && stored.builtIn !== undefined) return isBuildingRole(stored.builtIn) ? builtInRole(stored.builtIn) : NO_ROLE;

  const { role } = stored;
  if (!role || !isSide(role.side)) return NO_ROLE;
  const allowed = permissionsFor(role.side);
  const held = Array.isArray(role.permissions) ? role.permissions : [];
  return {
    key: null,
    id: role.id,
    name: typeof role.name === "string" ? role.name : "",
    side: role.side,
    // In the order of the list, each once: what the row holds beyond it is not read.
    permissions: allowed.filter((permission) => held.includes(permission)),
  };
}

// ─── Viewers ─────────────────────────────────────────────

/**
 * An admin as the rules read one: the building it is acting in, the side of its role there
 * and what that role holds. A session fits as it is; code that asks for someone who is not
 * signed in (an email's recipient, the weekly digest) makes one with viewerFor().
 */
export type AdminViewer = {
  type: "admin";
  /** The building it is in. Null: none, which only a system admin can be. */
  buildingId: string | null;
  side: RoleSide;
  permissions: readonly Permission[];
};

/** The viewer that an admin with `role` in `buildingId` is. */
export function viewerFor(role: Pick<Role, "side" | "permissions">, buildingId: string | null): AdminViewer {
  return { type: "admin", buildingId, side: role.side, permissions: role.permissions };
}

/**
 * Who is looking, as the browser is told: a unit, or an admin with the side and the
 * permissions of its role, and nothing else of the session. The navigation chooses its
 * links by it. It decides nothing: every page and route asks the session on the server.
 */
export type Access = { type: "unit" } | { type: "admin"; side: RoleSide; permissions: readonly Permission[] } | null;

/** The Access of whoever a session belongs to: only what the browser needs of it. */
export function accessOf(session: { type: "unit" } | { type: "admin"; side: RoleSide; permissions: readonly Permission[] } | null): Access {
  if (!session) return null;
  return session.type === "unit" ? { type: "unit" } : { type: "admin", side: session.side, permissions: [...session.permissions] };
}

type Anyone = { type?: unknown; side?: unknown; permissions?: unknown } | null | undefined;

/** Whether `viewer` is an admin on the tenant side. Any other side, and none, is not. */
export function onTenantSide(viewer: Anyone): boolean {
  return viewer?.type === "admin" && viewer.side === "tenant";
}

/**
 * Whether `viewer` may do what `permission` names. The side is checked before the
 * permission: a viewer that is not on the tenant side is refused everything a role on the
 * management side may not hold, whatever it carries. A unit holds none: what a unit may do
 * is in the rules themselves.
 */
export function can(viewer: Anyone, permission: Permission): boolean {
  if (viewer?.type !== "admin" || !isPermission(permission)) return false;
  const { side } = viewer;
  if (side !== "tenant" && side !== "management") return false;
  if (side !== "tenant" && PERMISSIONS[permission].holds !== "either side") return false;
  return Array.isArray(viewer.permissions) && viewer.permissions.includes(permission);
}

/** Whether `viewer` holds every one of `permissions`: nobody gives a role that holds more than they do. */
export function holdsAll(viewer: Anyone, permissions: readonly Permission[]): boolean {
  return Array.isArray(permissions) && permissions.every((permission) => can(viewer, permission));
}

// ─── A role in a record ──────────────────────────────────

// A code is lowercase letters, digits and underscores, as every key of a built-in role is.
const CODE = /^[a-z0-9_]+$/;

/**
 * How a role is written into a record that outlives it (who acted, in the audit log; who
 * sent or marked a report): the key of a built-in role, or the name a defined role had at
 * that moment. The record then reads the same after the role is renamed or removed. A
 * defined role is never named like a code (roleNameProblem), so the two cannot be mistaken.
 */
export function roleStamp(role: RoleName): string {
  return role.key ?? role.name;
}

/** Whether a stamp names the system admin's role: the one role that is no building's. A page uses it to choose where "back" leads. */
export function isSystemAdminRole(stamp: string | null | undefined): boolean {
  return stamp === ("system_admin" satisfies BuiltInRole);
}

/** The role a stamp names. A code that is no built-in role's key names nothing known. */
export function stampedRole(stamp: string): RoleName {
  if (Object.hasOwn(BUILT_IN_ROLES, stamp)) return { key: stamp as BuiltInRole, name: "" };
  return { key: null, name: CODE.test(stamp) ? "" : stamp };
}

export const ROLE_NAME_MAX = 60;

// What the built-in roles are called in English, without case or spacing: a defined role
// may not pass for one of them.
const RESERVED_NAMES = ["system admin", "tenant rep", "management rep", "mgmt rep"];

/**
 * Why `name` cannot be the name of a defined role, or null if it can. A name is one line of
 * text that could not be a code, is not what a built-in role is called and holds no email
 * address.
 */
export function roleNameProblem(name: unknown): string | null {
  if (typeof name !== "string") return "A role needs a name";
  const text = name.trim();
  if (!text) return "A role needs a name";
  if (text.length > ROLE_NAME_MAX) return `A role's name is at most ${ROLE_NAME_MAX} characters`;
  if (/[\u0000-\u001f\u007f]/.test(text)) return "A role's name is one line of text";
  if (CODE.test(text)) return "Start the name with a capital letter, or use more than one word";
  // The admin log keeps a role's name for good, and names no person and no address.
  if (text.includes("@")) return "Name the office, not a person: a role's name cannot hold an email address";
  if (RESERVED_NAMES.includes(text.toLowerCase().replace(/\s+/g, " "))) return "That is the name of a built-in role";
  return null;
}
