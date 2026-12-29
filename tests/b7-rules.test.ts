import { beforeEach, describe, expect, it, vi } from "vitest";

const blob = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return { get: vi.fn(), head: vi.fn(), del: vi.fn(), clientToken: vi.fn(), BlobNotFoundError };
});
vi.mock("@vercel/blob", () => ({ get: blob.get, head: blob.head, del: blob.del, put: vi.fn(), BlobNotFoundError: blob.BlobNotFoundError }));
vi.mock("@vercel/blob/client", () => ({ generateClientTokenFromReadWriteToken: blob.clientToken }));

import { POST as createBulletin } from "@/app/api/admin/bulletin/route";
import { DELETE as deleteComment } from "@/app/api/admin/comments/[id]/route";
import { POST as inviteMgmtRep } from "@/app/api/admin/invite-mgmt/route";
import { GET as listMembers } from "@/app/api/admin/members/route";
import { POST as addFigure } from "@/app/api/admin/governance/figures/route";
import { POST as callMeeting } from "@/app/api/admin/governance/meetings/route";
import { PUT as changeRules } from "@/app/api/admin/governance/rules/route";
import { PUT as enterWeights } from "@/app/api/admin/governance/weights/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { DELETE as deletePost, PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { GET as adminPosts } from "@/app/api/admin/posts/route";
import { PATCH as threadReport } from "@/app/api/admin/reports/[id]/thread/route";
import { POST as addResource } from "@/app/api/admin/resources/route";
import { POST as createSectionRoute, PUT as changeSection } from "@/app/api/admin/sections/route";
import { DELETE as removeSkillListing } from "@/app/api/admin/skills/[id]/route";
import { POST as rotate } from "@/app/api/admin/units/[id]/rotate/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { POST as createComment } from "@/app/api/comments/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import { PATCH as markReport } from "@/app/api/reports/[id]/route";
import { POST as sendReport } from "@/app/api/send-report/route";
import { POST as upload } from "@/app/api/upload/route";
import { PATCH as changeAudience } from "@/app/api/vault/[id]/route";
import { POST as startUpload } from "@/app/api/vault/uploads/route";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import ResourcesPage from "@/app/mutual-aid/resources/page";
import PostPage from "@/app/post/[id]/page";
import PostPrintPage from "@/app/post/[id]/print/page";
import ReportsPage from "@/app/reports/page";
import { canReadAuditLog, readAuditLog } from "@/lib/audit-log";
import { getSession, type SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { mayMessage } from "@/lib/messages";
import { mutualAidReader } from "@/lib/mutual-aid";
import { PERMISSIONS, permissionsFor, type AdminViewer, type Permission } from "@/lib/permissions";
import { canSeeTenantNames, postVisibilityWhere, sectionVisibilityWhere } from "@/lib/post-filters";
import { postLevelsFor } from "@/lib/post-input";
import { canSeeReports, reportVisibilityWhere } from "@/lib/reports";
import { keptVaultWhere, vaultKeeper, vaultWhere } from "@/lib/vault";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createComment as addComment, createPost, createRole, createSection, createUnit } from "./helpers/factories";
import { setMode } from "./helpers/governance";
import { createLocalResource, createSkillListing } from "./helpers/mutual-aid";
import { NOT_FOUND, elementsNamed, pageText } from "./helpers/page";
import { createReport } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin } from "./helpers/session";
import { VAULT_TOKEN, createVaultDocument, fakeVaultStore, type FakeVaultStore } from "./helpers/vault";
import { adminViewer } from "./helpers/viewers";

// What each permission opens, asked of the rules and of the routes with roles a system
// admin could define. The three built-in roles are in the tests that were there before;
// here a role holds one permission, or all but one, or nothing, or sits on the other side
// of the wall carrying everything.

type Session = NonNullable<SessionData>;

const ALL = Object.keys(PERMISSIONS) as Permission[];
const OF_A_BUILDING = permissionsFor("tenant");
const TITLES = { open: "Hallway light", closed: "Rent strike plan", aid: "Soup to share", forRep: "Leak, for the rep", toUnits: "Note to 2B", draft: "Draft about heat" };

let store: FakeVaultStore;
beforeEach(() => {
  vi.stubEnv("VAULT_READ_WRITE_TOKEN", VAULT_TOKEN);
  store = fakeVaultStore(blob);
});

/** One building with something behind every rule. */
async function scene() {
  const building = await createBuilding({ name: "Home House" });
  const open = await createSection(building.id, { slug: "issues", name: "Issues", hasIssueTracking: true, sortOrder: 1 });
  const closed = await createSection(building.id, { slug: "organizing", name: "Organizing", tenantOnly: true, sortOrder: 2 });
  const aid = await createSection(building.id, { slug: "mutual-aid", name: "Mutual aid", tenantOnly: true, mutualAid: true, sortOrder: 3 });
  const unitA = await createUnit(building.id, { label: "1A", firstName: "Ana", email: "ana@example.test" });
  const unitB = await createUnit(building.id, { label: "2B", firstName: "Ben" });
  // A unit that wrote nothing and is named nowhere: what it is shown is what any unit of the building is.
  const unitC = await createUnit(building.id, { label: "3C", isRegistered: false });
  const posts = {
    open: await createPost(open, { unitId: unitA.id, title: TITLES.open, status: "reported" }),
    closed: await createPost(closed, { unitId: unitA.id, title: TITLES.closed }),
    aid: await createPost(aid, { unitId: unitA.id, title: TITLES.aid }),
    forRep: await createPost(open, { unitId: unitA.id, title: TITLES.forRep, visibility: "admin_only", status: "reported" }),
    toUnits: await createPost(open, { unitId: unitA.id, title: TITLES.toUnits, visibility: "units", recipients: { create: [{ unitId: unitB.id }] } }),
    draft: await createPost(open, { unitId: unitA.id, title: TITLES.draft, visibility: "draft" }),
  };
  const comment = await addComment(posts.open.id, { unitId: unitB.id, body: "A comment" });
  const report = await createReport(building.id, { unitId: unitA.id, subject: "Heat complaint" });
  const documents = {
    ofUnit: await createVaultDocument(store, { unit: unitA }, { title: "Lease of 1A" }),
    reps: await createVaultDocument(store, { buildingId: building.id, audience: "reps" }, { title: "Notes for the reps" }),
    tenants: await createVaultDocument(store, { buildingId: building.id, audience: "tenants" }, { title: "Tenants' handbook" }),
    everyone: await createVaultDocument(store, { buildingId: building.id, audience: "everyone" }, { title: "House rules" }),
  };
  const listing = await createSkillListing(unitA, { note: "I fix bikes" });
  await createLocalResource(building.id, { name: "Hardware store" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  // A board's mode, in which the routes of an association are open as well.
  await setMode(building.id, "coop");
  await prisma.auditLogEntry.createMany({
    data: [
      { buildingId: building.id, kind: "section_created", actorRole: "tenant_rep", actorId: tenantRep.id, details: { section: "Issues" } },
      { buildingId: building.id, kind: "unit_qr_rotated", actorRole: "tenant_rep", actorId: tenantRep.id, unitId: unitA.id, restricted: true, details: { unit: { unit: "1A" } } },
    ],
  });
  return { building, sections: { open, closed, aid }, unitA, unitB, unitC, posts, comment, report, documents, listing, tenantRep };
}

type Scene = Awaited<ReturnType<typeof scene>>;

const viewerIn = (buildingId: unknown, side: unknown, permissions: unknown) => ({ type: "admin", side, permissions, buildingId }) as AdminViewer;
const viewer = (s: Scene, side: unknown, permissions: unknown) => viewerIn(s.building.id, side, permissions);
const unitViewer = (unit: { id: string; buildingId: string; qrTokenCreatedAt: Date }) => ({ type: "unit" as const, unitId: unit.id, buildingId: unit.buildingId, since: unit.qrTokenCreatedAt });

/** Everything the rules give a viewer, in one object, to compare two viewers with. */
async function shown(v: AdminViewer | ReturnType<typeof unitViewer>) {
  const titles = async (where: object) => (await prisma.post.findMany({ where, orderBy: { title: "asc" }, select: { title: true } })).map((post) => post.title);
  return {
    posts: await titles(postVisibilityWhere(v)),
    sections: (await prisma.section.findMany({ where: sectionVisibilityWhere(v), orderBy: { sortOrder: "asc" }, select: { slug: true } })).map((section) => section.slug),
    documents: (await prisma.vaultDocument.findMany({ where: vaultWhere(v), orderBy: { title: "asc" }, select: { title: true } })).map((document) => document.title),
    reports: (await prisma.report.findMany({ where: reportVisibilityWhere(v), select: { subject: true } })).map((report) => report.subject),
  };
}

/** What the rules that take a session say of an admin viewer. */
const asked = (v: AdminViewer) => {
  const session = { ...v, role: "", adminId: "nobody", email: "", name: null } as unknown as Extract<Session, { type: "admin" }>;
  return {
    names: canSeeTenantNames(v),
    reports: canSeeReports(v),
    keeps: vaultKeeper(v),
    readsLog: canReadAuditLog(session),
    mutualAid: mutualAidReader(session),
    messages: mayMessage(session),
    levels: postLevelsFor(session),
  };
};

const BUILDING_LEVEL = [TITLES.open, TITLES.closed, TITLES.aid].sort();
const NOTHING_ASKED = { names: false, reports: false, keeps: null, readsLog: true, mutualAid: null, messages: false, levels: [] };

describe("a role on the tenant side that holds nothing", () => {
  it("is shown no more than any unit of the building is", async () => {
    const s = await scene();
    const bare = viewer(s, "tenant", []);

    const given = await shown(bare);

    // What a unit that wrote nothing and is named nowhere is shown: no more, and nothing of any household's own.
    expect(given).toEqual(await shown(unitViewer(s.unitC)));
    expect(given).toEqual({
      posts: BUILDING_LEVEL,
      sections: ["issues", "organizing", "mutual-aid"],
      documents: ["House rules", "Tenants' handbook"],
      reports: [],
    });
    expect(asked(bare)).toEqual(NOTHING_ASKED);
  });

  it("reads the admin log as a unit that no entry concerns: what happened, and the details only of what is not restricted", async () => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Bare Role", permissions: [] }), s.building.id));

    const log = await readAuditLog((await getSession())!);

    expect(log?.lines.map((line) => [line.kind, line.details]).sort()).toEqual([
      ["section_created", { section: "Issues" }],
      ["unit_qr_rotated", null],
    ]);
  });

  it("is given no first name, no door code and no sign of who has registered", async () => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Bare Role", permissions: [] }), s.building.id));

    const units = (await (await adminUnits()).json()) as Record<string, unknown>[];
    const posts = await (await adminPosts()).text();

    expect(units.map((unit) => Object.keys(unit).sort())).toEqual(Array(3).fill(["_count", "floor", "id", "label", "letter"]));
    expect(posts).not.toMatch(/Ana|Ben|firstName":"/);
  });
});

describe("what each permission opens, and nothing else", () => {
  const BARE = { posts: BUILDING_LEVEL, sections: ["issues", "organizing", "mutual-aid"], documents: ["House rules", "Tenants' handbook"], reports: [] as string[] };

  it.each([
    ["read_rep_posts", { posts: [...BUILDING_LEVEL, TITLES.forRep].sort() }, {}],
    ["tenant_names", {}, { names: true }],
    ["reports", { reports: ["Heat complaint"] }, { reports: true }],
    ["keep_vault", { documents: ["House rules", "Notes for the reps", "Tenants' handbook"] }, { keeps: "building" }],
    ["mutual_aid", {}, { mutualAid: "keeper" }],
    ["messages", {}, { messages: true }],
    ["post", {}, { levels: ["building"] }],
    ["comment", {}, {}],
    ["moderate", {}, {}],
    ["door_codes", {}, {}],
    ["manage_sections", {}, {}],
    ["audit_details", {}, {}],
    ["public_page", {}, {}],
    // What it opens beyond this scene, drafts of motions and of minutes, is in b8-rules.test.ts.
    ["association", {}, {}],
    ["board", {}, {}],
    ["assign_roles", {}, {}],
  ] as const)("%s", async (permission, opens, answers) => {
    const s = await scene();
    const only = viewer(s, "tenant", [permission]);

    expect(await shown(only)).toEqual({ ...BARE, ...opens });
    expect(asked(only)).toEqual({ ...NOTHING_ASKED, ...answers });
  });

  it("the list above names every permission a role of a building can hold", () => {
    // A permission added later is added to the table above, with what it opens.
    expect(OF_A_BUILDING).toHaveLength(16);
  });

  it("no admin is ever shown a post to chosen units, a draft or a unit's own document, whatever it holds", async () => {
    const s = await scene();

    for (const v of [viewer(s, "tenant", OF_A_BUILDING), viewer(s, "tenant", ALL), adminViewer("system_admin", s.building.id), adminViewer("system_admin", null)]) {
      const given = await shown(v);
      expect(given.posts).not.toContain(TITLES.toUnits);
      expect(given.posts).not.toContain(TITLES.draft);
      expect(given.documents).not.toContain("Lease of 1A");
    }
  });

  it("writes for the tenant rep only with both the permission to post and the one to read such posts", async () => {
    const s = await scene();
    const levels = (permissions: Permission[]) => asked(viewer(s, "tenant", permissions)).levels;

    expect(levels(["read_rep_posts"])).toEqual([]);
    expect(levels(["post"])).toEqual(["building"]);
    expect(levels(["post", "read_rep_posts"])).toEqual(["building", "admin_only"]);
  });

  it("the details of a restricted entry of the admin log are for a role that holds audit_details", async () => {
    const s = await scene();
    const detailsFor = async (permissions: Permission[]) => {
      await signInAsAdmin(await createAdminWithRole(await createRole({ permissions }), s.building.id));
      const log = await readAuditLog((await getSession())!);
      return log?.lines.find((line) => line.kind === "unit_qr_rotated")?.details;
    };

    expect(await detailsFor(OF_A_BUILDING.filter((permission) => permission !== "audit_details"))).toBeNull();
    expect(await detailsFor(["audit_details"])).toEqual({ unit: { unit: "1A" } });
  });
});

describe("the wall: a viewer on the management side", () => {
  it("is shown what a management rep is shown, whatever permissions it carries", async () => {
    const s = await scene();
    const managementRep = adminViewer("mgmt_rep", s.building.id);

    for (const permissions of [[], ["comment"], OF_A_BUILDING, ALL, [...ALL, "everything", "*"]]) {
      const carrying = viewer(s, "management", permissions);
      expect(await shown(carrying)).toEqual(await shown(managementRep));
      expect(asked(carrying)).toEqual(asked(managementRep));
    }
    // And that is: the posts for the whole building outside a tenant-only section, and the documents shared with management.
    expect(await shown(managementRep)).toEqual({ posts: [TITLES.open], sections: ["issues"], documents: ["House rules"], reports: [] });
    expect(asked(managementRep)).toEqual({ names: false, reports: false, keeps: null, readsLog: false, mutualAid: null, messages: false, levels: [] });
  });

  it("keeps nothing in the vault and is refused every page of the tenant side, with a role defined for it", async () => {
    const s = await scene();
    const manager = await createAdminWithRole(await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] }), s.building.id);
    await signInAsAdmin(manager);
    const withId = (id: string) => ({ params: Promise.resolve({ id }) });

    expect(await prisma.vaultDocument.count({ where: keptVaultWhere(adminViewer("mgmt_rep", s.building.id)) })).toBe(0);
    await expect(AuditLogPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject(NOT_FOUND);
    await expect(ReportsPage()).rejects.toMatchObject(NOT_FOUND);
    await expect(ResourcesPage()).rejects.toMatchObject(NOT_FOUND);
    await expect(PostPage(withId(s.posts.closed.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(PostPage(withId(s.posts.forRep.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(PostPrintPage(withId(s.posts.open.id))).rejects.toMatchObject(NOT_FOUND);
    const dashboard = pageText(await DashboardPage());
    expect(dashboard).toContain(TITLES.open);
    for (const hidden of [TITLES.closed, TITLES.aid, TITLES.forRep, "Organizing", "Mutual aid", "/reports", "/send-report", "/new-post", "/mutual-aid/skills"]) expect(dashboard).not.toContain(hidden);
    // It is shown as what it is.
    expect(dashboard).toContain("Property Manager (management)");
  });
});

describe("failing closed", () => {
  it.each([
    ["no side", { permissions: ALL }],
    ["a side the code does not know", { side: "board", permissions: ALL }],
    ["a side in other letter case", { side: "Tenant", permissions: ALL }],
    ["a role's name and nothing else, as a viewer was built before", { role: "tenant_rep" }],
    ["a name the code never knew", { role: "board_member" }],
  ])("a viewer with %s is given the least: what a management rep is shown", async (_, fields) => {
    const s = await scene();
    const malformed = { type: "admin", buildingId: s.building.id, ...fields } as unknown as AdminViewer;

    expect(await shown(malformed)).toEqual({ posts: [TITLES.open], sections: ["issues"], documents: ["House rules"], reports: [] });
    expect(asked(malformed)).toEqual({ names: false, reports: false, keeps: null, readsLog: false, mutualAid: null, messages: false, levels: [] });
  });

  it.each([
    ["permissions that are not a list", "read_rep_posts"],
    ["permissions as an object", { read_rep_posts: true }],
    ["permissions the code does not know", ["read_everything", "*", "READ_REP_POSTS"]],
    ["no permissions", undefined],
  ])("a viewer on the tenant side with %s holds nothing", async (_, permissions) => {
    const s = await scene();
    const malformed = viewer(s, "tenant", permissions);

    expect(await shown(malformed)).toEqual(await shown(viewer(s, "tenant", [])));
    expect(asked(malformed)).toEqual(NOTHING_ASKED);
  });

  // Prisma drops a filter whose value is undefined: a missing building must mean "nothing", never "every building".
  it.each([
    ["no building", undefined],
    ["an empty building", ""],
    ["null", null],
    ["a building that is not text", { id: "x" }],
  ])("an admin of a building with %s is shown nothing at all, on either side", async (_, buildingId) => {
    await scene();
    await createPost(await createSection((await createBuilding()).id), { title: "Elsewhere" });

    for (const side of ["tenant", "management"]) {
      const nowhere = viewerIn(buildingId, side, OF_A_BUILDING);
      expect(await shown(nowhere)).toEqual({ posts: [], sections: [], documents: [], reports: [] });
      expect(await prisma.vaultDocument.count({ where: keptVaultWhere(nowhere) })).toBe(0);
    }
  });

  it("nobody is shown a post without a building: not the management side, whatever it carries, and not a system admin", async () => {
    await scene();

    expect((await shown(viewerIn(null, "management", ALL))).posts).toEqual([]);
    expect((await shown(viewerIn(null, "management", ALL))).sections).toEqual([]);
    // A system admin enters a building first, which the building's admin log records.
    expect((await shown(adminViewer("system_admin", null))).posts).toEqual([]);
  });

  it("an account whose role was removed from under it has no session, and one whose role holds something unknown holds the rest", async () => {
    const s = await scene();
    const role = await createRole({ name: "Odd Role", permissions: ["comment"] });
    const holder = await createAdminWithRole(role, s.building.id);
    // What no route writes: a permission from a later version of the code, next to one this code knows.
    await prisma.$executeRawUnsafe(`UPDATE roles SET permissions = ARRAY['comment', 'sign_documents', 'manage_buildings']::text[] WHERE id = $1`, role.id);
    await signInAsAdmin(holder);

    expect(await getSession()).toMatchObject({ side: "tenant", permissions: ["comment"] });

    await prisma.adminMembership.deleteMany({ where: { adminId: holder.id } });
    expect(await getSession()).toBeNull();
  });
});

// One request a permission is asked for, as an admin of the scene's building.
type Probe = { route: string; request: (s: Scene) => Promise<Response> };
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (path: string, method: string, body?: unknown) => apiRequest(path, { method, body });

// "public_page" is asked for by phase B12, whose own tests ask its routes. So is "messages" by
// phase B14 (tests/b14-visitors.test.ts): its route answers 404 and not 403 to whoever does not hold it.
const PROBES: Record<Exclude<Permission, "manage_buildings" | "define_roles" | "tenant_names" | "audit_details" | "read_rep_posts" | "public_page" | "messages">, Probe[]> = {
  comment: [{ route: "POST /api/comments", request: (s) => createComment(json("/api/comments", "POST", { postId: s.posts.open.id, content: "A comment" })) }],
  post: [
    { route: "POST /api/posts", request: (s) => createPostRoute(json("/api/posts", "POST", { title: "A post", content: "Text", sectionId: s.sections.open.id })) },
    { route: "POST /api/admin/bulletin", request: (s) => createBulletin(json("/api/admin/bulletin", "POST", { title: "A bulletin", content: "Text", sectionId: s.sections.open.id })) },
  ],
  moderate: [
    { route: "PATCH /api/admin/posts/[id]", request: (s) => updatePost(json("/api/admin/posts/x", "PATCH", { isPinned: true }), withId(s.posts.open.id)) },
    { route: "PATCH /api/admin/posts/[id]/moderate", request: (s) => moderatePost(json("/api/admin/posts/x/moderate", "PATCH", { action: "status", value: "fixed" }), withId(s.posts.open.id)) },
    { route: "DELETE /api/admin/posts/[id]", request: (s) => deletePost(json("/api/admin/posts/x", "DELETE"), withId(s.posts.open.id)) },
    { route: "DELETE /api/admin/comments/[id]", request: (s) => deleteComment(json("/api/admin/comments/x", "DELETE"), withId(s.comment.id)) },
  ],
  door_codes: [{ route: "POST /api/admin/units/[id]/rotate", request: (s) => rotate(json("/api/admin/units/x/rotate", "POST"), withId(s.unitC.id)) }],
  manage_sections: [
    { route: "POST /api/admin/sections", request: () => createSectionRoute(json("/api/admin/sections", "POST", { name: "Parking", slug: "parking" })) },
    { route: "PUT /api/admin/sections", request: (s) => changeSection(json("/api/admin/sections", "PUT", { id: s.sections.open.id, name: "Repairs" })) },
  ],
  reports: [
    { route: "PATCH /api/admin/reports/[id]/thread", request: (s) => threadReport(json("/api/admin/reports/x/thread", "PATCH", { title: "Heat" }), withId(s.report.id)) },
    // Without an email key a report that may be sent is answered 503: what is asked here is whether the caller may send one.
    { route: "POST /api/send-report", request: () => sendReport(json("/api/send-report", "POST", { to: "landlord@example.test", subject: "Heat", message: "No heat" })) },
  ],
  keep_vault: [
    { route: "POST /api/vault/uploads", request: () => startUpload(json("/api/vault/uploads", "POST", { title: "Letter.pdf", contentType: "application/pdf", size: 1000 })) },
    { route: "PATCH /api/vault/[id]", request: (s) => changeAudience(json("/api/vault/x", "PATCH", { audience: "tenants" }), withId(s.documents.reps.id)) },
  ],
  mutual_aid: [
    { route: "POST /api/admin/resources", request: () => addResource(json("/api/admin/resources", "POST", { name: "Bakery" })) },
    { route: "DELETE /api/admin/skills/[id]", request: (s) => removeSkillListing(json("/api/admin/skills/x", "DELETE"), withId(s.listing.id)) },
  ],
  association: [
    { route: "POST /api/admin/governance/meetings", request: () => callMeeting(json("/api/admin/governance/meetings", "POST", { title: "Meeting", startsAt: "2027-01-12T19:00" })) },
    { route: "PUT /api/admin/governance/rules", request: () => changeRules(json("/api/admin/governance/rules", "PUT", { quorumPercent: 60, majorityRule: "two_thirds" })) },
  ],
  board: [
    { route: "POST /api/admin/governance/meetings, a closed session", request: () => callMeeting(json("/api/admin/governance/meetings", "POST", { title: "Session", startsAt: "2027-01-12T19:00", closed: true })) },
    { route: "PUT /api/admin/governance/weights", request: (s) => enterWeights(json("/api/admin/governance/weights", "PUT", { weights: [{ unitId: s.unitA.id, weight: "250" }] })) },
    { route: "POST /api/admin/governance/figures", request: () => addFigure(json("/api/admin/governance/figures", "POST", { kind: "income", year: 2027, name: "Maintenance", planned: "1000" })) },
  ],
  assign_roles: [
    { route: "GET /api/admin/members", request: () => listMembers() },
    { route: "POST /api/admin/invite-mgmt", request: () => inviteMgmtRep(json("/api/admin/invite-mgmt", "POST", { email: "manager@example.test" })) },
  ],
};

describe("each route asks for its permission, and for no role by name", () => {
  const cases = (Object.keys(PROBES) as (keyof typeof PROBES)[]).flatMap((permission) => PROBES[permission].map((probe) => ({ permission, ...probe })));

  it.each(cases)("$route is refused to a role that holds everything but $permission", async ({ permission, request }) => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "All But One", permissions: OF_A_BUILDING.filter((held) => held !== permission) }), s.building.id));
    const before = await everyRow();

    const response = await request(s);

    expect(response.status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it.each(cases)("$route is open to a role that holds $permission and nothing else", async ({ permission, request }) => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Only One", permissions: [permission] }), s.building.id));

    const response = await request(s);

    // Not refused for what the caller is. (503: the email service, which no test has.)
    expect([200, 201, 503]).toContain(response.status);
  });

  it.each(cases.filter(({ permission }) => permission !== "comment"))("$route is refused to a role on the management side", async ({ request }) => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] }), s.building.id));
    const before = await everyRow();

    const response = await request(s);

    expect(response.status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("a role on the management side comments if it holds comment, on a post it may open and on no other", async () => {
    const s = await scene();
    const comment = (postId: string) => createComment(json("/api/comments", "POST", { postId, content: "From management" }));

    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Property Manager", side: "management", permissions: ["comment"] }), s.building.id));
    expect((await comment(s.posts.open.id)).status).toBe(200);
    for (const post of [s.posts.closed, s.posts.aid, s.posts.forRep, s.posts.toUnits, s.posts.draft]) expect((await comment(post.id)).status).toBe(404);

    // A role defined to read and nothing more.
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Observer", side: "management", permissions: [] }), s.building.id));
    const before = await everyRow();
    expect((await comment(s.posts.open.id)).status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("the units list gives a door code to a role that holds door_codes, and who has registered to one that holds tenant_names", async () => {
    const s = await scene();
    const keysFor = async (permissions: Permission[]) => {
      await signInAsAdmin(await createAdminWithRole(await createRole({ permissions }), s.building.id));
      return Object.keys(((await (await adminUnits()).json()) as object[])[0]).sort();
    };
    const BARE = ["_count", "floor", "id", "label", "letter"];

    expect(await keysFor(OF_A_BUILDING.filter((held) => held !== "door_codes" && held !== "tenant_names"))).toEqual(BARE);
    expect(await keysFor(["door_codes"])).toEqual([...BARE, "qrToken"].sort());
    expect(await keysFor(["tenant_names"])).toEqual([...BARE, "isRegistered"].sort());
  });

  it("a first name reaches a role that holds tenant_names, and no other", async () => {
    const s = await scene();
    const namesFor = async (permissions: Permission[]) => {
      await signInAsAdmin(await createAdminWithRole(await createRole({ permissions }), s.building.id));
      return (await (await adminPosts()).text()).includes("Ana");
    };

    expect(await namesFor(OF_A_BUILDING.filter((held) => held !== "tenant_names"))).toBe(false);
    expect(await namesFor(["tenant_names"])).toBe(true);
  });

  it("a post for the tenant rep only is written, read and marked by a role that holds read_rep_posts", async () => {
    const s = await scene();
    const without = await createAdminWithRole(await createRole({ name: "Without", permissions: OF_A_BUILDING.filter((held) => held !== "read_rep_posts") }), s.building.id);
    await signInAsAdmin(without);
    const forRep = { title: "For the reps", content: "Text", sectionId: s.sections.open.id, visibility: "admin_only" };

    expect((await createPostRoute(json("/api/posts", "POST", forRep))).status).toBe(400);
    await expect(PostPage(withId(s.posts.forRep.id))).rejects.toMatchObject(NOT_FOUND);
    expect((await updatePost(json("/api/admin/posts/x", "PATCH", { status: "fixed" }), withId(s.posts.forRep.id))).status).toBe(404);
    expect((await createComment(json("/api/comments", "POST", { postId: s.posts.forRep.id, content: "A comment" }))).status).toBe(404);

    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "With", permissions: ["post", "read_rep_posts"] }), s.building.id));
    expect((await createPostRoute(json("/api/posts", "POST", forRep))).status).toBe(200);
    expect(pageText(await PostPage(withId(s.posts.forRep.id)))).toContain(TITLES.forRep);
  });

  it("a role that does not comment is shown no form to comment with, and one that neither comments nor posts stores no photo", async () => {
    const s = await scene();
    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Reader", permissions: [] }), s.building.id));

    expect(elementsNamed(await PostPage(withId(s.posts.open.id)), "CommentForm")).toEqual([]);
    expect((await upload(new Request("http://localhost:3000/api/upload", { method: "POST", body: new FormData() }))).status).toBe(403);
    expect((await markReport(json("/api/reports/x", "PATCH", { status: "resolved" }), withId(s.report.id))).status).toBe(404);

    await signInAsAdmin(await createAdminWithRole(await createRole({ name: "Commenter", permissions: ["comment"] }), s.building.id));
    expect(elementsNamed(await PostPage(withId(s.posts.open.id)), "CommentForm")).toHaveLength(1);
    expect((await upload(new Request("http://localhost:3000/api/upload", { method: "POST", body: new FormData() }))).status).toBe(400);
  });
});
