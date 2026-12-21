import { adminNavItems } from "@/components/admin-nav";
import type { SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";

// What tests/b7-unchanged.test.ts cannot ask in the same words before and after phase B7,
// because B7 changes where it is kept. Everything else in that file is the same text on
// both sides of the change. This file is the version from before B7: the walk's records
// (tests/b7-unchanged/) were written with it.

type Session = NonNullable<SessionData>;
type AdminSession = Extract<Session, { type: "admin" }>;

/** Who the server takes a visitor for, as getSession() said it before B7. */
export function inTheWordsOfBefore(session: Session) {
  return { ...session, since: undefined };
}

/**
 * Every admin account as what it is, and where: its address, its name, who invited it, and
 * for each building it has a role in, the role and the email settings it has there. The
 * walk compares this before and after each request instead of the rows of `admins`, whose
 * columns B7 moves.
 */
export async function adminAccounts() {
  const admins = await prisma.admin.findMany({ orderBy: { email: "asc" } });
  return admins.map((admin) => ({
    id: admin.id,
    email: admin.email,
    name: admin.name,
    invitedBy: admin.invitedBy,
    passwordHash: admin.passwordHash,
    createdAt: admin.createdAt,
    systemAdmin: admin.role === "system_admin",
    roles:
      admin.role === "system_admin" || !admin.buildingId
        ? []
        : [
            {
              buildingId: admin.buildingId,
              role: admin.role as string,
              autoForwardPosts: admin.autoForwardPosts,
              autoForwardSections: admin.autoForwardSections,
              notifyDigest: admin.notifyDigest,
            },
          ],
  }));
}

/**
 * The links the navigation of a building's admin pages shows this admin. Three of those
 * pages are drawn in the browser, where the walk cannot look: this is the decision they
 * make there.
 */
export function adminNavFor(session: AdminSession): string[] {
  return adminNavItems(session.role).map((item) => item.href);
}

/** A record without what B7 added to the pages. Before B7 there is nothing to leave out. */
export function withoutWhatB7Added(record: string): string {
  return record;
}
