import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Metadata } from "next";
import { NOT_FOUND_SEGMENT_KEY } from "next/dist/shared/lib/segment";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import RootLayout from "@/app/layout";
import * as notFoundPage from "@/app/not-found";
import { buildBreadcrumb } from "@/components/breadcrumb";
import { adminStrings, appStrings } from "@/i18n/strings";
import { getSession } from "@/lib/auth";
import { closeMotion } from "@/lib/motions";
import type { AdminSession } from "@/lib/governance";
import { accessOf } from "@/lib/permissions";
import { createAdmin, createAdminWithRole, createBuilding, createPost, createRole, createSection, createUnit } from "./helpers/factories";
import { createDraft, createMeeting, createOpenMotion, setMode } from "./helpers/governance";
import { NOT_FOUND, elementsNamed } from "./helpers/page";
import { createReport } from "./helpers/reports";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

// A page that refuses somebody with a 404 does not tell them its name in the tab or in the
// trail at the top: both are those of an address that leads nowhere. Every page that can
// refuse, asked by every kind of visitor.
//
// The trail over a refused page is drawn in the browser, where the page that stands in for it
// says that nothing was found (LeadsNowhere). There is no browser here: this looks whether that
// page holds it, and at the trail there is then. The rest is looked at by hand.

const { at } = vi.hoisted(() => ({ at: { pathname: "/", segment: "" } }));

vi.mock("next/font/google", () => ({ DM_Sans: () => ({ variable: "" }), Archivo_Black: () => ({ variable: "" }) }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => at.pathname,
  useSelectedLayoutSegment: () => at.segment,
  useRouter: () => ({}),
}));
vi.mock("next/link", () => ({ default: (props: ComponentProps<"a">) => createElement("a", props) }));

// ─── Who asks ────────────────────────────────────────────

const VISITORS = [
  "unit", // a household, which wrote the posts and the reports below
  "neighbor", // another household of the building
  "next", // the household that has 7C now; the one before it left a post and a report behind
  "rep", // the tenant rep
  "mgmt", // the management rep
  "manager", // another role on the management side
  "helper", // a role on the tenant side that holds nothing
  "board", // a role on the tenant side that holds "board" and nothing else
  "system", // a system admin who has entered the building
  "outside", // a system admin who has entered none
  "elsewhere", // the tenant rep of another building
  "nobody", // not signed in
] as const;
type Visitor = (typeof VISITORS)[number];

type Mode = "none" | "association" | "coop";

/** A building with something behind every page, in `mode`, and everybody who asks. */
async function house(mode: Mode) {
  const building = await createBuilding({ name: "Elm House", publicSlug: "elm-house" });
  const other = await createBuilding();
  const issues = await createSection(building.id, { slug: "issues" });
  const organizing = await createSection(building.id, { slug: "organizing", tenantOnly: true });

  const unit = await createUnit(building.id, { qrTokenCreatedAt: new Date("2026-01-01T00:00:00Z") });
  const neighbor = await createUnit(building.id, { qrTokenCreatedAt: new Date("2026-01-01T00:00:00Z") });
  const next = await createUnit(building.id, { label: "7C", qrTokenCreatedAt: new Date("2026-12-01T00:00:00Z") });
  const before = { unitId: next.id, createdAt: new Date("2026-06-01T00:00:00Z") };
  const rep = await createAdmin("tenant_rep", building.id);
  const mgmt = await createAdmin("mgmt_rep", building.id);
  const system = await createAdmin("system_admin", null);
  const elsewhere = await createAdmin("tenant_rep", other.id);
  const manager = await createAdminWithRole(await createRole({ side: "management" }), building.id);
  const helper = await createAdminWithRole(await createRole({ permissions: [] }), building.id);
  const board = await createAdminWithRole(await createRole({ permissions: ["board"] }), building.id);

  const signIn: Record<Visitor, () => unknown> = {
    unit: () => signInAsUnit(unit),
    neighbor: () => signInAsUnit(neighbor),
    next: () => signInAsUnit(next),
    rep: () => signInAsAdmin(rep),
    mgmt: () => signInAsAdmin(mgmt),
    manager: () => signInAsAdmin(manager),
    helper: () => signInAsAdmin(helper),
    board: () => signInAsAdmin(board),
    system: () => signInAsAdmin(system, building.id),
    outside: () => signInAsAdmin(system),
    elsewhere: () => signInAsAdmin(elsewhere),
    nobody: signOut,
  };

  // A building that has no association any more keeps what it wrote down as one.
  for (const { id } of [building, other]) await setMode(id, mode === "none" ? "association" : mode);
  const meeting = await createMeeting(building);
  const voters = [{ unit }, { unit: neighbor }];
  const closed = await createOpenMotion(building, voters, { meetingId: meeting.id });
  await signIn.rep();
  await closeMotion((await getSession()) as AdminSession, building.id, closed.id);

  const ids = {
    building: building.id,
    post: (await createPost(issues, { unitId: unit.id })).id,
    organizing: (await createPost(organizing, { unitId: unit.id })).id,
    forTheRep: (await createPost(issues, { unitId: unit.id, visibility: "admin_only" })).id,
    draft: (await createPost(issues, { unitId: unit.id, visibility: "draft" })).id,
    leftPost: (await createPost(issues, { ...before, visibility: "admin_only" })).id,
    report: (await createReport(building.id, { unitId: unit.id })).id,
    leftReport: (await createReport(building.id, before)).id,
    meeting: meeting.id,
    session: mode === "coop" ? (await createMeeting(building, { closed: true })).id : "",
    open: (await createOpenMotion(building, voters)).id,
    closed: closed.id,
    unopened: (await createDraft(building)).id,
    nothing: "no-such-id",
  };
  if (mode === "none") for (const { id } of [building, other]) await setMode(id, "none");
  return { ids, signIn };
}

// ─── What they are answered ──────────────────────────────

type Props = { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> };
type Page = { default: (props: Props) => Promise<unknown>; generateMetadata: (props: Props) => Promise<Metadata> };

const encoded = (params: Record<string, string>) => Object.fromEntries(Object.entries(params).map(([name, part]) => [name, encodeURIComponent(part)]));

/** The title and the trail the visitor is left with at `pathname`, or where they are sent instead. */
async function answer(page: Page, pathname: string, { params = {}, query = {} }: { params?: Record<string, string>; query?: Record<string, string> } = {}) {
  const searchParams = Promise.resolve(query);
  let drawn: unknown;
  try {
    // Next.js gives a page the parts of its address encoded, and its title the same parts decoded.
    drawn = await page.default({ params: Promise.resolve(encoded(params)), searchParams });
  } catch (thrown) {
    const { digest = "" } = thrown as { digest?: string };
    if (digest.startsWith("NEXT_REDIRECT;")) return `sent to ${digest.split(";")[2]}`;
    if (digest !== NOT_FOUND.digest) throw thrown;
    // What Next.js draws in its place.
    drawn = await notFoundPage.default();
  }
  const nowhere = elementsNamed(drawn, "LeadsNowhere").length > 0;
  const trail = buildBreadcrumb(pathname, (key: string) => key, accessOf(await getSession()), nowhere).map(({ label }) => label);
  return { title: (await page.generateMetadata({ params: Promise.resolve(params), searchParams })).title, trail };
}

const everybodyBut = (...shown: Visitor[]) => VISITORS.filter((visitor) => !shown.includes(visitor));
const EVERYBODY = everybodyBut();
const MANAGEMENT: Visitor[] = ["mgmt", "manager"];
const WITHOUT_THE_PERMISSION: Visitor[] = [...MANAGEMENT, "helper", "board"];

/** Who is sent to another page instead, by a page that needs an account, a building or an admin. */
type Sent = Partial<Record<Visitor, string>>;
const ACCOUNTS: Sent = { nobody: "/" };
const IN_A_BUILDING: Sent = { ...ACCOUNTS, outside: "/admin/system" };
const ADMINS: Sent = { unit: "/admin/login", neighbor: "/admin/login", next: "/admin/login", nobody: "/admin/login" };
const ADMINS_IN_A_BUILDING: Sent = { ...ADMINS, outside: "/admin/system" };
const SYSTEM_ADMINS: Sent = { ...ADMINS, rep: "/admin/login", mgmt: "/admin/login", manager: "/admin/login", helper: "/admin/login", board: "/admin/login", elsewhere: "/admin/login" };
const WRITERS: Sent = { ...IN_A_BUILDING, mgmt: "/dashboard", manager: "/dashboard", helper: "/dashboard", board: "/dashboard" };

type Id = keyof Awaited<ReturnType<typeof house>>["ids"];
type Row = {
  route: string;
  /** The row of the building the page is asked for, or the words of the address. */
  of?: Id | `/${string}`;
  query?: Id;
  title: string;
  trail: string[];
  sent: Sent;
  /** Who is refused. Everybody who is neither refused nor sent away is shown the page, under its own name. */
  refused: Visitor[] | Partial<Record<Mode, Visitor[]>>;
};

const { audit_title, skills_title, resources_title, reports_title, breadcrumb_report, print_report_heading, breadcrumb_post, print_post_heading, new_post_title, messages_title } = appStrings;
const { gov_crumb, gov_finances_title, gov_offices_title, gov_weights_title, gov_crumb_meeting, gov_crumb_motion } = appStrings;
const report = { trail: ["nav_dashboard", "reports_title", "breadcrumb_report"], sent: ACCOUNTS };
const post = { trail: ["nav_dashboard", "breadcrumb_post"], sent: ACCOUNTS };
const meeting = { route: "/governance/meetings/[id]", title: gov_crumb_meeting, trail: ["nav_dashboard", "gov_crumb", "gov_crumb_meeting"], sent: IN_A_BUILDING };
const motion = { route: "/governance/motions/[id]", title: gov_crumb_motion, trail: ["nav_dashboard", "gov_crumb", "gov_crumb_motion"], sent: IN_A_BUILDING };
const draft = { route: "/new-post", title: new_post_title, trail: ["nav_dashboard", "new_post_title"], sent: WRITERS };
const section = { route: "/section/[slug]", sent: IN_A_BUILDING };
const publicPage = { route: "/building/[slug]", trail: ["TENANTNET.NYC", "breadcrumb_public_page"], sent: {} };
const systemPage = { route: "/admin/system/buildings/[buildingId]", title: adminStrings.building_info, trail: ["breadcrumb_system", "breadcrumb_buildings", "breadcrumb_building"], sent: SYSTEM_ADMINS };

const ROWS: Row[] = [
  { route: "/audit-log", title: audit_title, trail: ["nav_dashboard", "audit_title"], sent: ACCOUNTS, refused: MANAGEMENT },
  { route: "/mutual-aid/skills", title: skills_title, trail: ["nav_dashboard", "skills_title"], sent: IN_A_BUILDING, refused: WITHOUT_THE_PERMISSION },
  { route: "/mutual-aid/resources", title: resources_title, trail: ["nav_dashboard", "resources_title"], sent: IN_A_BUILDING, refused: WITHOUT_THE_PERMISSION },
  { route: "/messages", title: messages_title, trail: ["nav_dashboard", "messages_title"], sent: ACCOUNTS, refused: [...WITHOUT_THE_PERMISSION, "system", "outside"] },

  { route: "/reports", title: reports_title, trail: ["nav_dashboard", "reports_title"], sent: IN_A_BUILDING, refused: WITHOUT_THE_PERMISSION },
  { ...report, route: "/reports/[id]", title: breadcrumb_report, of: "report", refused: everybodyBut("unit", "rep", "system") },
  { ...report, route: "/reports/[id]", title: breadcrumb_report, of: "leftReport", refused: everybodyBut("rep", "system") },
  { ...report, route: "/reports/[id]", title: breadcrumb_report, of: "nothing", refused: EVERYBODY },
  { ...report, route: "/reports/[id]/print", title: print_report_heading, of: "report", refused: everybodyBut("unit", "rep", "system") },
  { ...report, route: "/reports/[id]/print", title: print_report_heading, of: "nothing", refused: EVERYBODY },

  // A system admin who has entered no building is shown no post: entering one is recorded.
  { ...post, route: "/post/[id]", title: breadcrumb_post, of: "post", refused: ["outside", "elsewhere"] },
  { ...post, route: "/post/[id]", title: breadcrumb_post, of: "organizing", refused: [...MANAGEMENT, "outside", "elsewhere"] },
  { ...post, route: "/post/[id]", title: breadcrumb_post, of: "forTheRep", refused: everybodyBut("unit", "rep", "system") },
  { ...post, route: "/post/[id]", title: breadcrumb_post, of: "leftPost", refused: everybodyBut("rep", "system") },
  { ...post, route: "/post/[id]", title: breadcrumb_post, of: "nothing", refused: EVERYBODY },
  // Of a post it can read, management has no print view; of a draft, nobody.
  { ...post, route: "/post/[id]/print", title: print_post_heading, of: "post", refused: [...MANAGEMENT, "outside", "elsewhere"] },
  { ...post, route: "/post/[id]/print", title: print_post_heading, of: "draft", refused: EVERYBODY },
  { ...post, route: "/post/[id]/print", title: print_post_heading, of: "nothing", refused: EVERYBODY },
  { ...draft, refused: [] },
  { ...draft, query: "draft", refused: everybodyBut("unit") },
  { ...draft, query: "post", refused: EVERYBODY },
  { ...section, of: "/organizing", title: "organizing", trail: ["nav_dashboard", "organizing"], refused: [...MANAGEMENT, "elsewhere"] },
  { ...section, of: "/no-such-section", title: "no such section", trail: ["nav_dashboard", "no such section"], refused: EVERYBODY },
  { ...publicPage, of: "/elm-house", title: "Elm House", refused: [] },
  { ...publicPage, of: "/closed", title: "Elm House", refused: EVERYBODY },

  { route: "/governance", title: gov_crumb, trail: ["nav_dashboard", "gov_crumb"], sent: IN_A_BUILDING, refused: { none: EVERYBODY, association: MANAGEMENT, coop: [] } },
  { route: "/governance/offices", title: gov_offices_title, trail: ["nav_dashboard", "gov_crumb", "gov_crumb_offices"], sent: IN_A_BUILDING, refused: { none: EVERYBODY, association: MANAGEMENT, coop: MANAGEMENT } },
  { route: "/governance/finances", title: gov_finances_title, trail: ["nav_dashboard", "gov_crumb", "gov_finances_title"], sent: IN_A_BUILDING, refused: { none: EVERYBODY, association: EVERYBODY, coop: MANAGEMENT } },
  { route: "/governance/weights", title: gov_weights_title, trail: ["nav_dashboard", "gov_crumb", "gov_weights_title"], sent: IN_A_BUILDING, refused: { none: EVERYBODY, association: EVERYBODY, coop: everybodyBut("board") } },
  { ...meeting, of: "meeting", refused: { none: EVERYBODY, association: [...MANAGEMENT, "elsewhere"], coop: ["elsewhere"] } },
  { ...meeting, of: "session", refused: { coop: everybodyBut("board") } },
  { ...meeting, of: "nothing", refused: EVERYBODY },
  { ...motion, of: "open", refused: { none: EVERYBODY, association: [...MANAGEMENT, "elsewhere"], coop: [...MANAGEMENT, "elsewhere"] } },
  { ...motion, of: "closed", refused: { none: EVERYBODY, association: [...MANAGEMENT, "elsewhere"], coop: ["elsewhere"] } },
  { ...motion, of: "unopened", refused: { none: EVERYBODY, association: everybodyBut("rep", "system") } },
  { ...motion, of: "nothing", refused: EVERYBODY },

  { route: "/admin/admins", title: adminStrings.admins_title, trail: ["breadcrumb_admin", "breadcrumb_admins"], sent: ADMINS_IN_A_BUILDING, refused: WITHOUT_THE_PERMISSION },
  { route: "/admin/public-page", title: adminStrings.public_page_title, trail: ["breadcrumb_admin", "breadcrumb_public_page"], sent: ADMINS_IN_A_BUILDING, refused: WITHOUT_THE_PERMISSION },
  { ...systemPage, of: "building", refused: [] },
  { ...systemPage, of: "nothing", refused: EVERYBODY },
];

const fileOf = (route: string) => `src/app${route}/page.tsx`;
const CASES = ROWS.flatMap((row) =>
  Object.entries(Array.isArray(row.refused) ? { association: row.refused } : row.refused).map(([mode, refused]) => ({ ...row, mode: mode as Mode, refused, what: [row.route, row.of ?? row.query].filter(Boolean).join(" of ") })),
);

describe("the title and the trail: the page's own for whoever is shown it, those of no page for whoever is refused", () => {
  it.each(CASES)("$what, in a building whose mode is $mode", async ({ route, of, query, title, trail, sent, refused, mode }) => {
    const { ids, signIn } = await house(mode);
    const page = (await import(resolve(fileOf(route)))) as Page;
    const value = of?.startsWith("/") ? of.slice(1) : ids[of as Id];
    const pathname = route.replace(/\[\w+\]/, value);
    const values = { params: { id: value, slug: value, buildingId: value }, query: query && { draft: ids[query] } };

    const answers: Partial<Record<Visitor, unknown>> = {};
    for (const visitor of VISITORS) {
      await signIn[visitor]();
      answers[visitor] = await answer(page, pathname, values);
    }

    const expected = (visitor: Visitor) => (sent[visitor] ? `sent to ${sent[visitor]}` : refused.includes(visitor) ? { title: "Page not found", trail: trail.slice(0, 1) } : { title, trail });
    expect(answers).toEqual(Object.fromEntries(VISITORS.map((visitor) => [visitor, expected(visitor)])));
  });

  // Postgres cannot look up a NUL character. The page is never given one ("%00"), its title is.
  it.each([...new Set(ROWS.map(({ route }) => route).filter((route) => route.includes("[")))])("%s, of an id that cannot be looked up", async (route) => {
    const { signIn } = await house("association");
    await signIn.system();
    const page = (await import(resolve(fileOf(route)))) as Page;

    const { trail } = ROWS.find((row) => row.route === route)!;
    expect(await answer(page, route.replace(/\[\w+\]/, "%00"), { params: { id: "\0", slug: "\0", buildingId: "\0" } })).toEqual({ title: "Page not found", trail: trail.slice(0, 1) });
  });

  it("is asked here of every page that can refuse somebody", () => {
    const refusing = globSync("src/app/**/page.tsx").filter((file) => /\b(notFound|openGovernancePage)\(/.test(readFileSync(file, "utf8")));

    expect([...new Set(ROWS.map(({ route }) => fileOf(route)))].sort()).toEqual(refusing.sort());
  });
});

// ─── An address that leads nowhere ───────────────────────

const drawnAt = async (pathname: string, segment: string, page: ReactNode) => {
  Object.assign(at, { pathname, segment });
  const { prelude } = await prerender(await RootLayout({ children: page }));
  const [trail] = /<ol .*?<\/ol>/.exec(await new Response(prelude as ReadableStream).text())!;
  return trail.replace(/<span[^>]*>\/<\/span>/g, "").match(/[^<>]+(?=<\/(a|span)>)/g);
};

describe("an address that leads nowhere", () => {
  it("has the title and the trail that a refused page is given", async () => {
    for (const [pathname, root] of [["/nonsense", "nav_dashboard"], ["/admin/nonsense", "breadcrumb_admin"], ["/admin/system/nonsense", "breadcrumb_system"], ["/building/no/such", "TENANTNET.NYC"]]) {
      expect(await answer(notFoundPage, pathname)).toEqual({ title: "Page not found", trail: [root] });
    }
  });

  // Next.js draws these on the server, with the trail over them. Each starts with the address of a page.
  it.each([
    ["/governance/nonsense", "Dashboard"],
    ["/governance/meetings", "Dashboard"],
    ["/reports/a/b", "Dashboard"],
    ["/post/a/b", "Dashboard"],
    ["/section/a/b", "Dashboard"],
    ["/admin/system/buildings/a/b", "System"],
    ["/building/a/b", "TENANTNET.NYC"],
  ])("does not name the page that %s starts with, as the server sends it", async (pathname, root) => {
    expect(await drawnAt(pathname, NOT_FOUND_SEGMENT_KEY, await notFoundPage.default())).toEqual([root]);
  });

  it("is the only one the server draws a cut trail for", async () => {
    expect(await drawnAt("/governance/meetings/some-id", "governance", null)).toEqual(["Dashboard", "Meetings", "Meeting"]);
  });
});

describe("the page that stands in for one that was not found", () => {
  it("can tell the trail: the layout has both inside the same provider", async () => {
    const page = createElement("p", null, "The page");
    const [provider] = elementsNamed(await RootLayout({ children: page }), "BreadcrumbProvider");

    expect(elementsNamed(provider?.children, "Breadcrumb")).toHaveLength(1);
    expect(elementsNamed(provider?.children, "main").map(({ children }) => children)).toEqual([page]);
  });

  it("is the only one there is, and is drawn before anything of the page it stands in for", () => {
    // A second one would have to tell the trail as well. A loading.tsx would be sent before
    // the page has decided, with the trail over it.
    expect(globSync("src/app/**/{not-found,loading,forbidden,unauthorized,template,default}.tsx")).toEqual(["src/app/not-found.tsx"]);
  });
});
