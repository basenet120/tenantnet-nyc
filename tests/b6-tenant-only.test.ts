import { afterEach, describe, expect, it } from "vitest";
import AdminNotificationsPage from "@/app/admin/notifications/page";
import AdminDashboardPage from "@/app/admin/page";
import { POST as sendBulletin } from "@/app/api/admin/bulletin/route";
import { DELETE as deleteComment } from "@/app/api/admin/comments/[id]/route";
import { PATCH as saveNotificationSettings } from "@/app/api/admin/notification-settings/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { DELETE as deletePost, PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { GET as adminPosts } from "@/app/api/admin/posts/route";
import { POST as addSection, PUT as updateSection } from "@/app/api/admin/sections/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { POST as addComment } from "@/app/api/comments/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import { GET as listSections } from "@/app/api/sections/route";
import { POST as translate } from "@/app/api/translate/route";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import NewPostPage from "@/app/new-post/page";
import PostPage from "@/app/post/[id]/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { appStrings } from "@/i18n/strings";
import { readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canViewPost, postVisibilityWhere, sectionVisibilityWhere, type PostViewer } from "@/lib/post-filters";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { elementsNamed, NOT_FOUND, pageText, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

// Phase B6: a section can be tenant-only. A management rep is then shown neither the
// section nor anything in it, and is not told that it exists: not by a list, a count, a
// page, or an answer that differs from the answer for a section that is not there. (What
// reaches a management rep by email is in tests/b5-notifications.test.ts.)

const OPEN_TITLE = "Hallway light is out";
const CLOSED_TITLE = "Strike vote on Thursday";
const CLOSED_ADMIN_ONLY_TITLE = "Who has not paid in yet";
const CLOSED_NAME = "Rent strike plans";
const CLOSED_DESCRIPTION = "How we organize against the landlord";
const MGMT_COMMENT = "Management will look into the boiler";

/**
 * One building with two sections: "issues", which management reads, and "organizing", which
 * is tenant-only. Unit 1A wrote in both, pinned and open as issues. The tenant-only post
 * carries a comment by the management rep, as a section closed after the fact would.
 */
async function buildingWithTenantOnlySection() {
  const building = await createBuilding();
  const open = await createSection(building.id, { slug: "issues", name: "Open issues", hasIssueTracking: true, sortOrder: 1 });
  const closed = await createSection(building.id, {
    slug: "organizing",
    name: CLOSED_NAME,
    description: CLOSED_DESCRIPTION,
    hasIssueTracking: true,
    sortOrder: 2,
    tenantOnly: true,
  });
  const author = await createUnit(building.id, { label: "1A" });
  const other = await createUnit(building.id, { label: "2B" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);

  const byAuthor = { unitId: author.id, status: "reported", isPinned: true } as const;
  const openPost = await createPost(open, { ...byAuthor, title: OPEN_TITLE });
  const closedPost = await createPost(closed, { ...byAuthor, title: CLOSED_TITLE, body: "In 3B, at seven." });
  const closedAdminOnly = await createPost(closed, { ...byAuthor, title: CLOSED_ADMIN_ONLY_TITLE, visibility: "admin_only" });
  const openComment = await createComment(openPost.id, { unitId: author.id, body: "Still out" });
  const closedComment = await createComment(closedPost.id, { unitId: author.id, body: "Bring your lease" });
  const mgmtComment = await createComment(closedPost.id, { adminId: mgmtRep.id, body: MGMT_COMMENT });

  const signInAs = {
    author: () => signInAsUnit(author),
    other: () => signInAsUnit(other),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdmin: () => signInAsAdmin(systemAdmin, building.id),
    systemAdminOutside: () => signInAsAdmin(systemAdmin),
    anonymous: async () => signOut(),
  };
  return { building, open, closed, author, other, tenantRep, mgmtRep, systemAdmin, openPost, closedPost, closedAdminOnly, openComment, closedComment, mgmtComment, signInAs };
}

type World = Awaited<ReturnType<typeof buildingWithTenantOnlySection>>;
type Viewer = keyof World["signInAs"];

/** Everything by which the tenant-only section, or anything in it, could be recognized. */
const marksOf = (w: World) => [
  w.closed.id,
  CLOSED_NAME,
  CLOSED_DESCRIPTION,
  "organizing",
  w.closedPost.id,
  CLOSED_TITLE,
  "In 3B, at seven.",
  w.closedAdminOnly.id,
  CLOSED_ADMIN_ONLY_TITLE,
  w.closedComment.id,
  "Bring your lease",
  w.mgmtComment.id,
  MGMT_COMMENT,
];

function expectNothingOfTheClosedSection(text: string, w: World) {
  expect(marksOf(w).filter((mark) => text.includes(mark))).toEqual([]);
}

const TENANT_SIDE = [
  { viewer: "author", who: "the unit that wrote in it" },
  { viewer: "other", who: "another unit" },
  { viewer: "tenantRep", who: "the tenant rep" },
  { viewer: "systemAdmin", who: "a system admin who has entered the building" },
] as const;

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const postPage = (id: string) => PostPage({ params: Promise.resolve({ id }) });
const sectionPage = (slug: string, status?: string) => SectionFeedPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({ status }) });
const newPostPage = (query: { section?: string } = {}) => NewPostPage({ searchParams: Promise.resolve(query) });
const commentOn = (postId: string) => addComment(apiRequest("/api/comments", { body: { postId, content: "Noted." } }));
const translation = (sourceType: string, sourceId: string) => translate(apiRequest("/api/translate", { body: { toLang: "es", sourceType, sourceId } }));
const putSection = (body: unknown) => updateSection(apiRequest("/api/admin/sections", { method: "PUT", body }));
const postSection = (body: unknown) => addSection(apiRequest("/api/admin/sections", { body }));

async function changesBy(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { response, changes: rowsChanged(before, await everyRow()) };
}

/** The status and the body of an answer: two answers that are equal here tell the caller the same. */
const answer = async (response: Response) => ({ status: response.status, body: await response.text() });

// ─── The rule ────────────────────────────────────────────────────────────────

describe("the rule for a tenant-only section", () => {
  const titles = async (viewer: PostViewer) =>
    (await prisma.post.findMany({ where: postVisibilityWhere(viewer), orderBy: { createdAt: "asc" }, select: { title: true } })).map((post) => post.title);
  const sections = async (viewer: PostViewer) =>
    (await prisma.section.findMany({ where: sectionVisibilityWhere(viewer), orderBy: { sortOrder: "asc" }, select: { slug: true } })).map((section) => section.slug);

  it("hides the section and every post in it from a management rep, and from nobody on the tenant side", async () => {
    const w = await buildingWithTenantOnlySection();
    const buildingId = w.building.id;
    const mgmtRep: PostViewer = { type: "admin", role: "mgmt_rep", buildingId };

    expect(await titles(mgmtRep)).toEqual([OPEN_TITLE]);
    expect(await sections(mgmtRep)).toEqual(["issues"]);
    expect(await canViewPost(mgmtRep, w.closedPost.id)).toBe(false);
    expect(await canViewPost(mgmtRep, w.openPost.id)).toBe(true);

    for (const viewer of [
      { type: "unit", unitId: w.other.id, buildingId },
      { type: "admin", role: "tenant_rep", buildingId },
      { type: "admin", role: "system_admin", buildingId },
      { type: "admin", role: "system_admin", buildingId: null },
    ] as PostViewer[]) {
      // Another unit is not shown the admin-only post: the level of a post still counts.
      expect(await titles(viewer)).toEqual(viewer.type === "unit" ? [OPEN_TITLE, CLOSED_TITLE] : [OPEN_TITLE, CLOSED_TITLE, CLOSED_ADMIN_ONLY_TITLE]);
      expect(await sections(viewer)).toEqual(["issues", "organizing"]);
    }
  });

  it("gives a role it does not know a management rep's view of the sections", async () => {
    const w = await buildingWithTenantOnlySection();
    const stranger = { type: "admin", role: "board_member", buildingId: w.building.id } as unknown as PostViewer;

    expect(await sections(stranger)).toEqual(["issues"]);
    expect(await titles(stranger)).toEqual([OPEN_TITLE]);
  });

  it("shows no section of any building to a building admin without a building, or to a unit of another building", async () => {
    const w = await buildingWithTenantOnlySection();
    const elsewhere = await createBuilding();

    expect(await sections({ type: "admin", role: "tenant_rep", buildingId: null })).toEqual([]);
    expect(await sections({ type: "admin", role: "mgmt_rep", buildingId: null })).toEqual([]);
    expect(await sections({ type: "unit", unitId: w.author.id, buildingId: elsewhere.id })).toEqual([]);
    expect(await sections({ type: "admin", role: "mgmt_rep", buildingId: elsewhere.id })).toEqual([]);
  });
});

// ─── A management rep ────────────────────────────────────────────────────────

describe("a management rep, in a building with a tenant-only section", () => {
  it("is shown nothing of it on the dashboard, and the dashboard reads nothing of it", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    const page = await DashboardPage();

    expect(elementsNamed(page, "SectionNav")[0].sections).toMatchObject([{ slug: "issues" }]);
    expect(elementsNamed(page, "SectionNav")[0].sections).toHaveLength(1);
    expect(new Set(elementsNamed(page, "PostCard").map((card) => card.title))).toEqual(new Set([OPEN_TITLE]));
    expectNothingOfTheClosedSection(pageText(page), w);
    expectNothingOfTheClosedSection(await rowsReadBy(() => DashboardPage()), w);
  });

  it("gets the page of a section that is not there for the section's own page, with and without a status", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    await expect(sectionPage("organizing")).rejects.toMatchObject(NOT_FOUND);
    await expect(sectionPage("organizing", "reported")).rejects.toMatchObject(NOT_FOUND);
    await expect(sectionPage("no-such-section")).rejects.toMatchObject(NOT_FOUND);
    expectNothingOfTheClosedSection(await rowsReadBy(() => sectionPage("organizing").catch(() => null)), w);
    // The section it may read still opens.
    expect(pageText(await sectionPage("issues"))).toContain(OPEN_TITLE);
  });

  it("gets the page of a post that is not there for each post in it", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    await expect(postPage(w.closedPost.id)).rejects.toMatchObject(NOT_FOUND);
    await expect(postPage(w.closedAdminOnly.id)).rejects.toMatchObject(NOT_FOUND);
    expectNothingOfTheClosedSection(await rowsReadBy(() => postPage(w.closedPost.id).catch(() => null)), w);
    await expect(postPage(w.openPost.id)).resolves.toBeDefined();
  });

  it("is given neither the section nor its posts by the lists, and no count that includes them", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    const sections = await listSections();
    const posts = await adminPosts();
    const units = await adminUnits();
    const dashboard = await AdminDashboardPage();

    expect((await sections.clone().json()).map((section: { slug: string }) => section.slug)).toEqual(["issues"]);
    expect((await posts.clone().json()).map((post: { title: string }) => post.title)).toEqual([OPEN_TITLE]);
    const counts: { id: string; _count: { posts: number; comments: number } }[] = await units.clone().json();
    expect(counts.find((unit) => unit.id === w.author.id)?._count).toEqual({ posts: 1, comments: 1 });
    // Open issues, posts today, total posts.
    expect(elementsNamed(dashboard, "StatCard").map((card) => card.value)).toEqual([1, 1, 1]);
    for (const text of [await sections.text(), await posts.text(), await units.text(), pageText(dashboard), await rowsReadBy(() => AdminDashboardPage())]) {
      expectNothingOfTheClosedSection(text, w);
    }
  });

  it("is not given the place of a section in the building's order, where a gap would show that one is missing", async () => {
    const w = await buildingWithTenantOnlySection();
    // Three sections in order: management reads the first and the third.
    await createPost(await createSection(w.building.id, { slug: "community", sortOrder: 3 }), { unitId: w.author.id });
    await w.signInAs.mgmtRep();

    const answers = [await (await listSections()).text(), await (await adminPosts()).text(), await (await adminUnits()).text()];

    for (const text of answers) expect(text).not.toMatch(/sortOrder|sort_order/);
  });

  it("cannot comment on a post in it, and is answered as for a post that does not exist", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    const onClosed = await changesBy(() => commentOn(w.closedPost.id));
    const onNothing = await commentOn("no-such-post");

    expect(await answer(onClosed.response)).toEqual(await answer(onNothing));
    expect(onClosed.response.status).toBe(404);
    expect(onClosed.changes).toEqual([]);
    expect((await commentOn(w.openPost.id)).status).toBe(200);
  });

  it("gets no translation of a post or a comment in it, its own comment there included", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();
    const missing = await answer(await translation("post_title", "no-such-post"));

    for (const [sourceType, sourceId] of [
      ["post_title", w.closedPost.id],
      ["post_body", w.closedPost.id],
      ["post_title", w.closedAdminOnly.id],
      ["comment_body", w.closedComment.id],
      ["comment_body", w.mgmtComment.id],
    ]) {
      expect(await answer(await translation(sourceType, sourceId))).toEqual(missing);
    }
    expect(missing.status).toBe(404);
    expect((await translation("post_title", w.openPost.id)).status).toBe(200);
  });

  // Every route that takes the id of a section, or of a post in one. Whatever a management
  // rep is answered for the tenant-only section is what it is answered for an id that names
  // nothing, so the answer cannot be used to find out that the section is there.
  const PROBES: [string, (id: string, w: World) => Promise<Response>, number][] = [
    ["POST /api/posts", (id) => createPostRoute(apiRequest("/api/posts", { body: { title: "Notice", content: "From management.", sectionId: id } })), 403],
    ["POST /api/admin/bulletin", (id) => sendBulletin(apiRequest("/api/admin/bulletin", { body: { title: "Notice", content: "From management.", sectionId: id } })), 403],
    ["PUT /api/admin/sections (a name)", (id) => putSection({ id, name: "Renamed" }), 403],
    ["PUT /api/admin/sections (opening it)", (id) => putSection({ id, tenantOnly: false }), 403],
  ];

  it.each(PROBES)("is answered by %s for the section as for a section that does not exist", async (_, probe, status) => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    const forClosed = await changesBy(() => probe(w.closed.id, w));
    const forNothing = await probe("no-such-section", w);

    expect(await answer(forClosed.response)).toEqual(await answer(forNothing));
    expect(forClosed.response.status).toBe(status);
    expect(forClosed.changes).toEqual([]);
  });

  it.each<[string, (w: World) => Promise<Response>]>([
    ["PATCH /api/admin/posts/[id] (pin)", (w) => updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: false } }), withId(w.closedPost.id))],
    ["DELETE /api/admin/posts/[id]", (w) => deletePost(apiRequest("/api/admin/posts/x", { method: "DELETE" }), withId(w.closedPost.id))],
    ["PATCH /api/admin/posts/[id]/moderate", (w) => moderatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { action: "delete" } }), withId(w.closedPost.id))],
    ["DELETE /api/admin/comments/[id], its own comment", (w) => deleteComment(apiRequest("/api/admin/comments/x", { method: "DELETE" }), withId(w.mgmtComment.id))],
  ])("can change nothing in it: %s", async (_, attempt) => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    const { response, changes } = await changesBy(() => attempt(w));

    expect(response.status).toBe(403);
    expect(changes).toEqual([]);
    expectNothingOfTheClosedSection(await response.text(), w);
  });

  it("reads none of the audit log, where setting the flag is recorded", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();
    await putSection({ id: w.open.id, tenantOnly: true });
    await w.signInAs.mgmtRep();

    expect(await readAuditLog((await getSession())!)).toBeNull();
    await expect(AuditLogPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject(NOT_FOUND);
  });

  // These two files belong to no phase of this wave, so they could not be changed with the
  // rest: "Needs from the lead" in the pull request has the change for each. Until it is
  // made, a management rep is shown the names of tenant-only sections on its notification
  // settings, and these tests fail as written. `it.fails` turns that into a pass, and into a
  // failure the day the change is made: remove ".fails" then.
  it.fails("is not offered the section on its notification settings (src/app/admin/notifications/page.tsx)", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();

    expectNothingOfTheClosedSection(pageText(await AdminNotificationsPage()), w);
    expectNothingOfTheClosedSection(await rowsReadBy(() => AdminNotificationsPage()), w);
  });

  it.fails("is answered by PATCH /api/admin/notification-settings for the section as for a section that does not exist", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.mgmtRep();
    const naming = (id: string) =>
      saveNotificationSettings(apiRequest("/api/admin/notification-settings", { method: "PATCH", body: { autoForwardPosts: true, autoForwardSections: [id] } }));

    expect(await answer(await naming(w.closed.id))).toEqual(await answer(await naming("no-such-section")));
  });
});

// ─── The tenant side ─────────────────────────────────────────────────────────

describe.each(TENANT_SIDE)("a tenant-only section, for $who", ({ viewer }) => {
  it("is on the dashboard, marked, with its posts", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();

    const page = await DashboardPage();

    expect(elementsNamed(page, "SectionNav")[0].sections).toMatchObject([
      { slug: "issues", tenantOnly: false },
      { slug: "organizing", tenantOnly: true },
    ]);
    // In every list the dashboard has: pinned posts, the unit's own open issues, recent posts.
    const cards = elementsNamed(page, "PostCard");
    const marks = (title: string) => cards.filter((card) => card.title === title).map((card) => card.tenantOnly);
    const lists = viewer === "author" ? 3 : 2;
    expect(marks(CLOSED_TITLE)).toEqual(Array(lists).fill(true));
    expect(marks(OPEN_TITLE)).toEqual(Array(lists).fill(false));
  });

  it("opens, says that management cannot see it, and says what that does not protect against", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();

    const closed = pageText(await sectionPage("organizing"));
    const open = pageText(await sectionPage("issues"));

    expect(closed).toContain(CLOSED_TITLE);
    expect(closed).toContain(appStrings.tenant_only_notice);
    expect(closed).toContain(appStrings.tenant_only_discovery);
    // A section management reads carries neither: the mark is what tells the two apart.
    expect(open).not.toContain(appStrings.tenant_only_notice);
    expect(open).not.toContain(appStrings.tenant_only_discovery);
    expect(open).not.toContain(appStrings.tenant_only_badge);
  });

  it("marks the page of a post in it, takes a comment and gives a translation", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();

    expect(pageText(await postPage(w.closedPost.id))).toContain(appStrings.tenant_only_badge);
    expect(pageText(await postPage(w.openPost.id))).not.toContain(appStrings.tenant_only_badge);
    expect((await commentOn(w.closedPost.id)).status).toBe(200);
    expect((await translation("post_title", w.closedPost.id)).status).toBe(200);
    expect((await translation("comment_body", w.mgmtComment.id)).status).toBe(200);
  });

  it("is listed by GET /api/sections and on the page a post is written on, marked", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();

    const listed: { slug: string; tenantOnly: boolean }[] = await (await listSections()).json();
    const form = elementsNamed(await newPostPage(), "NewPostForm")[0];

    expect(listed.map(({ slug, tenantOnly }) => ({ slug, tenantOnly }))).toEqual([
      { slug: "issues", tenantOnly: false },
      { slug: "organizing", tenantOnly: true },
    ]);
    expect(form.sections).toEqual([
      { id: w.open.id, name: "Open issues", tenantOnly: false },
      { id: w.closed.id, name: CLOSED_NAME, tenantOnly: true },
    ]);
  });

  it("takes a post, which a management rep then cannot open", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();

    const response = await createPostRoute(apiRequest("/api/posts", { body: { title: "Flyers for the lobby", content: "Who can print?", sectionId: w.closed.id } }));

    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect(await canViewPost({ type: "admin", role: "mgmt_rep", buildingId: w.building.id }, id)).toBe(false);
    expect(await canViewPost({ type: "unit", unitId: w.other.id, buildingId: w.building.id }, id)).toBe(true);
  });
});

describe("a comment by the management rep in a section that was made tenant-only afterwards", () => {
  it("stays where it is for the tenant side, under the role, and is out of the management rep's reach", async () => {
    const w = await buildingWithTenantOnlySection();

    await w.signInAs.author();
    const page = pageText(await postPage(w.closedPost.id));
    expect(page).toContain(MGMT_COMMENT);
    expect(page).toContain("Mgmt Rep");

    await w.signInAs.mgmtRep();
    await expect(postPage(w.closedPost.id)).rejects.toMatchObject(NOT_FOUND);
    expect(await prisma.comment.count({ where: { id: w.mgmtComment.id } })).toBe(1);
  });
});

// ─── Setting and clearing the flag ───────────────────────────────────────────

describe("PUT /api/admin/sections, making a section tenant-only", () => {
  afterEach(acceptAuditEntries);

  it.each(["tenantRep", "systemAdmin", "systemAdminOutside"] as const)("is done by %s, takes effect at once and is recorded in the building's log", async (viewer) => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();
    const session = await getSession();
    if (session?.type !== "admin") throw new Error("Expected an admin's session");
    const mgmtRep: PostViewer = { type: "admin", role: "mgmt_rep", buildingId: w.building.id };
    expect(await canViewPost(mgmtRep, w.openPost.id)).toBe(true);

    const response = await putSection({ id: w.open.id, tenantOnly: true });

    expect(response.status).toBe(200);
    expect(await prisma.section.findUnique({ where: { id: w.open.id } })).toMatchObject({ tenantOnly: true, name: "Open issues" });
    expect(await canViewPost(mgmtRep, w.openPost.id)).toBe(false);
    expect(await auditEntries()).toEqual([
      auditEntry({
        kind: "section_closed_to_management",
        buildingId: w.building.id,
        actorRole: session.role,
        actorId: session.adminId,
        subjectId: w.open.id,
        details: { section: "Open issues" },
      }),
    ]);
  });

  it.each([
    { viewer: "mgmtRep", status: 403 },
    { viewer: "author", status: 401 },
    { viewer: "anonymous", status: 401 },
  ] as const)("is refused for $viewer, in either direction, and nothing is recorded", async ({ viewer, status }) => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs[viewer]();

    const closing = await changesBy(() => putSection({ id: w.open.id, tenantOnly: true }));
    const opening = await changesBy(() => putSection({ id: w.closed.id, tenantOnly: false }));

    expect([closing.response.status, opening.response.status]).toEqual([status, status]);
    expect([...closing.changes, ...opening.changes]).toEqual([]);
  });

  it("is refused for the tenant rep of another building, who is told the section does not exist", async () => {
    const w = await buildingWithTenantOnlySection();
    await signInAsAdmin(await createAdmin("tenant_rep", (await createBuilding()).id));

    const { response, changes } = await changesBy(() => putSection({ id: w.open.id, tenantOnly: true }));

    expect(response.status).toBe(404);
    expect(changes).toEqual([]);
  });

  it.each([["the text true", "true"], ["a number", 1], ["nothing", null], ["a list", [true]]])("refuses %s for the flag, and changes nothing", async (_, tenantOnly) => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    const { response, changes } = await changesBy(() => putSection({ id: w.open.id, name: "Renamed", tenantOnly }));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it("records nothing when the flag is set to what it already is", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    const closed = await putSection({ id: w.closed.id, tenantOnly: true });
    const open = await putSection({ id: w.open.id, tenantOnly: false });

    expect([closed.status, open.status]).toEqual([200, 200]);
    expect(await auditEntries()).toEqual([]);
  });

  it("records the flag and a new name as two entries", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    await putSection({ id: w.open.id, name: "Repairs", tenantOnly: true });

    const entries = await auditEntries();
    expect(entries.map(({ kind }) => kind).sort()).toEqual(["section_closed_to_management", "section_renamed"]);
    // The entry names the section as it is now called.
    expect(entries.find(({ kind }) => kind === "section_closed_to_management")?.details).toEqual({ section: "Repairs" });
  });

  it("is undone when its entry cannot be written", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();
    await refuseAuditEntries();
    const before = await everyRow();

    await expect(putSection({ id: w.open.id, tenantOnly: true })).rejects.toThrow();

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(await canViewPost({ type: "admin", role: "mgmt_rep", buildingId: w.building.id }, w.openPost.id)).toBe(true);
  });
});

describe("PUT /api/admin/sections, opening a tenant-only section to management", () => {
  afterEach(acceptAuditEntries);

  it("is refused while the section holds a post that is open to the whole building: tenants wrote it for tenants", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    const { response, changes } = await changesBy(() => putSection({ id: w.closed.id, tenantOnly: false, name: "Open now" }));

    expect(response.status).toBe(409);
    // Nothing of the request is done: not the new name either.
    expect(changes).toEqual([]);
    expect(await canViewPost({ type: "admin", role: "mgmt_rep", buildingId: w.building.id }, w.closedPost.id)).toBe(false);
  });

  it("is refused for a system admin as well, inside the building or outside it", async () => {
    const w = await buildingWithTenantOnlySection();

    for (const signIn of [w.signInAs.systemAdmin, w.signInAs.systemAdminOutside]) {
      await signIn();
      const { response, changes } = await changesBy(() => putSection({ id: w.closed.id, tenantOnly: false }));
      expect(response.status).toBe(409);
      expect(changes).toEqual([]);
    }
  });

  it("is done, and recorded, once nothing in the section would be shown to management by it", async () => {
    const w = await buildingWithTenantOnlySection();
    // What is left is for the tenant rep only, for named units, or a draft: opening the
    // section shows a management rep none of them.
    await prisma.post.delete({ where: { id: w.closedPost.id } });
    await createPost(w.closed, { unitId: w.author.id, title: "For 2B", visibility: "units", recipients: { create: [{ unitId: w.other.id }] } });
    await createPost(w.closed, { unitId: w.author.id, title: "Unfinished", visibility: "draft" });
    await w.signInAs.tenantRep();

    const response = await putSection({ id: w.closed.id, tenantOnly: false });

    expect(response.status).toBe(200);
    expect(await prisma.section.findUnique({ where: { id: w.closed.id } })).toMatchObject({ tenantOnly: false });
    expect(await auditEntries()).toEqual([
      auditEntry({
        kind: "section_opened_to_management",
        buildingId: w.building.id,
        actorRole: "tenant_rep",
        actorId: w.tenantRep.id,
        subjectId: w.closed.id,
        details: { section: CLOSED_NAME },
      }),
    ]);
    const mgmtRep: PostViewer = { type: "admin", role: "mgmt_rep", buildingId: w.building.id };
    expect(await prisma.post.findMany({ where: postVisibilityWhere(mgmtRep), select: { title: true } })).toEqual([{ title: OPEN_TITLE }]);
  });

  it("is undone when its entry cannot be written", async () => {
    const w = await buildingWithTenantOnlySection();
    await prisma.post.deleteMany({ where: { sectionId: w.closed.id } });
    await w.signInAs.tenantRep();
    await refuseAuditEntries();
    const before = await everyRow();

    await expect(putSection({ id: w.closed.id, tenantOnly: false })).rejects.toThrow();

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("POST /api/admin/sections", () => {
  it("adds a tenant-only section, hidden from management from the start, and records both facts", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    const response = await postSection({ name: "Legal fund", slug: "legal-fund", tenantOnly: true });

    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await prisma.section.findUnique({ where: { id } })).toMatchObject({ tenantOnly: true, buildingId: w.building.id });
    const by = { buildingId: w.building.id, actorRole: "tenant_rep", actorId: w.tenantRep.id, subjectId: id, details: { section: "Legal fund" } };
    expect(await auditEntries()).toEqual([auditEntry({ kind: "section_created", ...by }), auditEntry({ kind: "section_closed_to_management", ...by })]);
    await w.signInAs.mgmtRep();
    expect(await (await listSections()).text()).not.toContain("legal-fund");
  });

  it("adds a section that management reads when the flag is left out", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    const { id } = await (await postSection({ name: "Parking", slug: "parking" })).json();

    expect(await prisma.section.findUnique({ where: { id } })).toMatchObject({ tenantOnly: false });
    expect((await auditEntries()).map(({ kind }) => kind)).toEqual(["section_created"]);
  });

  it("refuses a flag that is not true or false, and adds nothing", async () => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();

    const { response, changes } = await changesBy(() => postSection({ name: "Legal fund", slug: "legal-fund", tenantOnly: "yes" }));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });
});

describe("the audit log, after a section is made tenant-only", () => {
  it.each(["author", "other", "tenantRep", "systemAdmin"] as const)("tells %s which section, and that an admin did it", async (viewer: Viewer) => {
    const w = await buildingWithTenantOnlySection();
    await w.signInAs.tenantRep();
    await putSection({ id: w.open.id, tenantOnly: true });
    await w.signInAs[viewer]();

    const log = await readAuditLog((await getSession())!);

    expect(log?.lines).toMatchObject([{ kind: "section_closed_to_management", actorRole: "tenant_rep", details: { section: "Open issues" } }]);
    const page = pageText(await AuditLogPage({ searchParams: Promise.resolve({}) }));
    expect(page).toContain("Made a section tenant-only");
    expect(page).toContain("Section: Open issues");
  });
});
