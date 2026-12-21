import { adminNavItems } from "@/components/admin-nav";
import type { SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { accessOf, resolveRole, roleStamp } from "@/lib/permissions";
import { MEMBERSHIP_ROLE } from "@/lib/roles";

// What tests/b7-unchanged.test.ts cannot ask in the same words before and after phase B7,
// because B7 changes where it is kept. Everything else in that file is the same text on
// both sides of the change. This file is the version from after B7: it says the same
// things as the version the walk's records (tests/b7-unchanged/) were written with, in the
// words of the code as it is now, and leaves out what B7 added.

type Session = NonNullable<SessionData>;
type AdminSession = Extract<Session, { type: "admin" }>;

/**
 * Who the server takes a visitor for, as getSession() said it before B7. Since B7 a session
 * also says which side its role is on and what the role holds: the rules read those two,
 * and the walk shows what they decide on every page and route.
 */
export function inTheWordsOfBefore(session: Session) {
  return { ...session, since: undefined, side: undefined, permissions: undefined };
}

/**
 * Every admin account as what it is, and where: its address, its name, who invited it, and
 * for each building it has a role in, the role and the email settings it has there. The
 * walk compares this before and after each request instead of the rows of `admins`, whose
 * columns B7 moved to `admin_memberships`.
 */
export async function adminAccounts() {
  const admins = await prisma.admin.findMany({
    orderBy: { email: "asc" },
    include: { memberships: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { ...MEMBERSHIP_ROLE, autoForwardPosts: true, autoForwardSections: true, notifyDigest: true } } },
  });
  return admins.map((admin) => ({
    id: admin.id,
    email: admin.email,
    name: admin.name,
    invitedBy: admin.invitedBy,
    passwordHash: admin.passwordHash,
    createdAt: admin.createdAt,
    systemAdmin: admin.isSystemAdmin,
    roles: admin.isSystemAdmin
      ? []
      : admin.memberships.map((membership) => ({
          buildingId: membership.buildingId,
          role: roleStamp(resolveRole(membership)),
          autoForwardPosts: membership.autoForwardPosts,
          autoForwardSections: membership.autoForwardSections,
          notifyDigest: membership.notifyDigest,
        })),
  }));
}

// The two links B7 added to the navigation: the page where roles are given in a building,
// and the page where a system admin defines them.
const ADDED_LINKS = ["/admin/admins", "/admin/system/roles"];

/**
 * The links the navigation of a building's admin pages shows this admin. Three of those
 * pages are drawn in the browser, where the walk cannot look: this is the decision they
 * make there.
 */
export function adminNavFor(session: AdminSession): string[] {
  return adminNavItems(accessOf(session))
    .map((item) => item.href)
    .filter((href) => !ADDED_LINKS.includes(href));
}

/**
 * A record without what B7 added, which the records written before it cannot have:
 * - the two links above, where a page draws them: a line that is such a link and its label;
 * - the two columns a post and a comment are signed with (the role its author wrote it in),
 *   where a request adds or removes a whole row.
 * Nothing else is taken out: what is left has to be the kept record, to the letter.
 */
export function withoutWhatB7Added(record: string): string {
  const links = new RegExp(`^<a href="(${ADDED_LINKS.join("|")})">[^<\\n]*</a>\\n`, "gm");
  return record.replace(links, "").replace(/,"author_role":(null|"[^"]*"),"author_side":(null|"[^"]*")/g, "");
}
