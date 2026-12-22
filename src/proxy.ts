import { NextResponse, type NextRequest } from "next/server";
import { canReadAuditLog } from "@/lib/audit-log";
import { getSession, sessionBuildingId, type SessionData } from "@/lib/auth";
import { governanceOf, isBoard, readsAsTenantSide } from "@/lib/governance";
import type { ActiveMode } from "@/lib/governance-limits";
import { mayMessage } from "@/lib/messages";
import { mutualAidReader } from "@/lib/mutual-aid";
import { can, type Permission } from "@/lib/permissions";
import { canSeeReports } from "@/lib/reports";

// Runs before the pages that are not for everybody who is signed in and before the route the
// messages page asks, and before nothing else.
//
// 1. For whoever such a page is not for, its address does not exist: signed in, they get the
//    answer of an address that leads nowhere, byte for byte what any made-up one gives. The page
//    and the route refuse as well, by themselves; only the answer would then tell.
//    A page that is for them and refuses one thing (this report, not that one) is not asked
//    here: it answers for it what it does for one that is not there.
// 2. The messages page gets a Content-Security-Policy of its own. It is where messages are
//    opened, so no script runs there but the site's, and nothing can be sent anywhere else. The
//    rest of the site has no such policy: docs/messages-threat-model.md, "The page itself".

// Next.js reads this list without running the file: it has to be written out.
export const config = {
  matcher: ["/messages", "/api/messages", "/audit-log", "/post/:id/print", "/reports/:path*", "/mutual-aid/:path*", "/governance/:path*", "/admin/admins", "/admin/public-page"],
};

type Session = NonNullable<SessionData>;
type Rule = (session: Session) => unknown;

/** A page for the admins whose role holds `permission`. It sends a unit to the admins' sign-in. */
const forAdmins = (permission: Permission): Rule => (session) => session.type === "unit" || can(session, permission);

/** A page under /governance, for whoever is told of the building's and passes `rule`. It sends a system admin in no building to choose one. */
const governed = (rule: (session: Session, mode: ActiveMode) => boolean = () => true): Rule => async (session) => {
  if (!sessionBuildingId(session)) return true;
  const governance = await governanceOf(session);
  return governance && rule(session, governance.mode);
};

/** Who each page is for, whatever it is then asked for. It asks the same by itself: tests/a9-refused-pages.test.ts compares the two. */
const PAGES: [address: RegExp, isFor: Rule][] = [
  [/^(\/api)?\/messages$/, mayMessage],
  [/^\/audit-log$|^\/post\/[^/]+\/print$/, canReadAuditLog],
  [/^\/reports(\/|$)/, canSeeReports],
  [/^\/mutual-aid\//, mutualAidReader],
  [/^\/governance$|^\/governance\/(meetings|motions)\//, governed()],
  [/^\/governance\/offices$/, governed(readsAsTenantSide)],
  [/^\/governance\/finances$/, governed((session, mode) => isBoard(mode) && readsAsTenantSide(session))],
  [/^\/governance\/weights$/, governed((session, mode) => isBoard(mode) && can(session, "board"))],
  [/^\/admin\/admins$/, forAdmins("assign_roles")],
  [/^\/admin\/public-page$/, forAdmins("public_page")],
];

export async function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname } = request.nextUrl;
  const session = await getSession();
  const isFor = PAGES.find(([address]) => address.test(pathname))?.[1];
  if (session && isFor && !(await isFor(session))) {
    headers.set("x-leads-nowhere", "1"); // next.config.ts
    return NextResponse.next({ request: { headers } });
  }
  if (pathname !== "/messages") return NextResponse.next();

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = [
    "default-src 'none'",
    // Scripts with this request's nonce, and what they load themselves. The development server needs eval.
    `script-src 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    // The components and the site's dialogs set inline styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

  // Next.js reads the nonce from the request, and puts it on the scripts it writes.
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}
