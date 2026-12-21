import { stampedRole, type RoleSide } from "./permissions";

type RoleString = "role_system_admin" | "role_tenant_rep" | "role_mgmt_rep" | "role_admin" | "role_on_management_side";

/**
 * A role in the reader's words, from how it is written in a session or a record
 * (roleStamp() in ./permissions.ts): a built-in role by its string, a defined role by the
 * name a system admin gave it. A defined role on the management side says so, whatever it
 * is called: nobody reads a comment thinking it came from the tenant side. A code that
 * names no role known here is "Staff".
 */
export function roleText(stamp: string, t: (key: RoleString) => string, side?: RoleSide): string {
  const { key, name } = stampedRole(stamp);
  if (key) return t(`role_${key}`);
  if (!name) return t("role_admin");
  return side === "management" ? t("role_on_management_side").replace("{role}", name) : name;
}

// Emails are in English, whatever language their reader chose on the site.
const IN_ENGLISH = { system_admin: "System Admin", tenant_rep: "Tenant Rep", mgmt_rep: "Management Rep" };

/** A role as an email names it: the same decisions as roleText(), in English. */
export function roleInEnglish(stamp: string, side?: RoleSide | null): string {
  const { key, name } = stampedRole(stamp);
  if (key) return IN_ENGLISH[key];
  if (!name) return "Building Admin";
  return side === "management" ? `${name} (management)` : name;
}
