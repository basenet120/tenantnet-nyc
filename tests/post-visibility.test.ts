import { describe, expect, it } from "vitest";
import AdminDashboardPage from "@/app/admin/page";
import BuildingDetailPage from "@/app/admin/system/buildings/[buildingId]/page";
import { DELETE as deleteComment } from "@/app/api/admin/comments/[id]/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { DELETE as deletePost, PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { GET as adminPosts } from "@/app/api/admin/posts/route";
import { PUT as updateSection } from "@/app/api/admin/sections/route";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { POST as addComment } from "@/app/api/comments/route";
import DashboardPage from "@/app/dashboard/page";
import PostPage from "@/app/post/[id]/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { prisma } from "@/lib/db";
import { canSeeTenantNames, canViewPost, postVisibilityWhere, type PostViewer } from "@/lib/post-filters";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { elementsNamed, NOT_FOUND, pageText, postRowsReadBy, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

const PUBLIC_TITLE = "Hallway light is out";
const PRIVATE_TITLE = "Rent strike meeting";

// What only the tenant in 1A, and the tenant side of the building, should ever hold.
const SECRETS = {
  qrToken: "qr-token-of-unit-1a",
  passwordHash: "password-hash-of-unit-1a",
  firstName: "Adalheid",
  lastName: "Lovelace-Tenant",
  email: "adalheid@example.test",
  username: "adalheid_1a",
  phone: "212-555-0100",
};

/**
 * One building with a public and a private post by unit 1A, both open issues, both pinned,
 * each with one comment by 1A, and one of every kind of viewer.
 */
async function buildingWithEveryViewer() {
  const building = await createBuilding();
  const section = await createSection(building.id, { slug: "issues", hasIssueTracking: true });
  const author = await createUnit(building.id, { label: "1A", ...SECRETS });
  const neighbour = await createUnit(building.id, { label: "2B" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);

  const byAuthor = { unitId: author.id, status: "reported", isPinned: true } as const;
  const publicPost = await createPost(section, { ...byAuthor, title: PUBLIC_TITLE });
  const privatePost = await createPost(section, { ...byAuthor, title: PRIVATE_TITLE, visibility: "admin_only" });
  const publicComment = await createComment(publicPost.id, { unitId: author.id });
  const privateComment = await createComment(privatePost.id, { unitId: author.id });

  const signInAs = {
    author: () => signInAsUnit(author),
    neighbour: () => signInAsUnit(neighbour),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdmin: () => signInAsAdmin(systemAdmin, building.id),
  };
  return { building, section, author, neighbour, tenantRep, mgmtRep, systemAdmin, publicPost, privatePost, publicComment, privateComment, signInAs };
}

const VIEWERS = [
  { viewer: "author", who: "the unit that wrote it", seesPrivate: true },
  { viewer: "neighbour", who: "another unit", seesPrivate: false },
  { viewer: "tenantRep", who: "the tenant rep", seesPrivate: true },
  { viewer: "mgmtRep", who: "a management rep", seesPrivate: false },
  { viewer: "systemAdmin", who: "a system admin", seesPrivate: true },
] as const;

const ADMINS = VIEWERS.filter(({ viewer }) => viewer !== "author" && viewer !== "neighbour");

const postPage = (id: string) => PostPage({ params: Promise.resolve({ id }) });
const sectionPage = (slug: string, status?: string) =>
  SectionFeedPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({ status }) });
const buildingPage = (buildingId: string) => BuildingDetailPage({ params: Promise.resolve({ buildingId }) });
const commentOn = (postId: string) => addComment(apiRequest("/api/comments", { body: { postId, content: "Thanks for flagging this." } }));
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

/** Present exactly when the viewer may see the private post. */
function expectPrivateTitle(text: string, seesPrivate: boolean) {
  expect(text).toContain(PUBLIC_TITLE);
  if (seesPrivate) expect(text).toContain(PRIVATE_TITLE);
  else expect(text).not.toContain(PRIVATE_TITLE);
}

describe("a private post", () => {
  describe.each(VIEWERS)("for $who", ({ viewer, seesPrivate }) => {
    it(`${seesPrivate ? "opens" : "is not found"} on its own page`, async () => {
      const { privatePost, publicPost, signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      if (seesPrivate) await expect(postPage(privatePost.id)).resolves.toBeDefined();
      else await expect(postPage(privatePost.id)).rejects.toMatchObject(NOT_FOUND);
      await expect(postPage(publicPost.id)).resolves.toBeDefined();
    });

    it(`is ${seesPrivate ? "listed" : "left out"} on the section page, with and without a status filter`, async () => {
      const { signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      expectPrivateTitle(pageText(await sectionPage("issues")), seesPrivate);
      expectPrivateTitle(pageText(await sectionPage("issues", "reported")), seesPrivate);
    });

    it(`is ${seesPrivate ? "listed" : "left out"} on the dashboard, among recent posts and pinned bulletins`, async () => {
      const { signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      const cards = elementsNamed(await DashboardPage(), "PostCard").map((card) => card.title);

      // Pinned, then (for the author only) their own open issues, then recent posts.
      const lists = viewer === "author" ? 3 : 2;
      expect(cards.filter((title) => title === PUBLIC_TITLE)).toHaveLength(lists);
      expect(cards.filter((title) => title === PRIVATE_TITLE)).toHaveLength(seesPrivate ? lists : 0);
    });

    it(`${seesPrivate ? "takes" : "refuses"} a comment`, async () => {
      const { privatePost, publicPost, signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      const onPrivate = await commentOn(privatePost.id);
      const onPublic = await commentOn(publicPost.id);

      expect(onPrivate.status).toBe(seesPrivate ? 200 : 404);
      expect(onPublic.status).toBe(200);
      // One comment was there already.
      expect(await prisma.comment.count({ where: { postId: privatePost.id } })).toBe(seesPrivate ? 2 : 1);
    });
  });

  it("names an admin who posted by role on the admin dashboard, and never by email: a management rep reads that list", async () => {
    const { building, section, signInAs } = await buildingWithEveryViewer();
    const nameless = await createAdmin("tenant_rep", building.id, { email: "nameless-rep@example.test" });
    const named = await createAdmin("tenant_rep", building.id, { email: "named-rep@example.test", name: "Dolores" });
    for (const admin of [nameless, named]) await createPost(section, { adminId: admin.id, unitId: null, title: "A bulletin" });

    for (const viewer of ["mgmtRep", "tenantRep"] as const) {
      await signInAs[viewer]();
      const text = pageText(await AdminDashboardPage());
      expect(text).toMatch(/A bulletin \S+ \S+ Tenant Rep\s+in\b/);
      expect(text).toMatch(/A bulletin \S+ \S+ Dolores \(Tenant Rep\)\s+in\b/);
      expect(text).not.toContain("example.test");
    }
  });

  describe.each(ADMINS)("for $who", ({ viewer, seesPrivate }) => {
    it(`is ${seesPrivate ? "counted and listed" : "neither counted nor listed"} on the admin dashboard`, async () => {
      const { signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      const page = await AdminDashboardPage();

      expectPrivateTitle(pageText(page), seesPrivate);
      // Open issues, posts today, total posts.
      const visible = seesPrivate ? 2 : 1;
      expect(elementsNamed(page, "StatCard").map((card) => card.value)).toEqual([visible, visible, visible]);
    });

    it(`is ${seesPrivate ? "returned" : "left out"} by GET /api/admin/posts`, async () => {
      const { signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      const posts: { title: string }[] = await (await adminPosts()).json();

      expect(posts.map((post) => post.title).sort()).toEqual(seesPrivate ? [PUBLIC_TITLE, PRIVATE_TITLE] : [PUBLIC_TITLE]);
    });

    it(`is ${seesPrivate ? "counted" : "not counted"}, with its comments, by GET /api/admin/units`, async () => {
      const { author, signInAs } = await buildingWithEveryViewer();
      await signInAs[viewer]();

      const units: { id: string; _count: { posts: number; comments: number } }[] = await (await adminUnits()).json();

      const visible = seesPrivate ? 2 : 1;
      expect(units.find((unit) => unit.id === author.id)?._count).toEqual({ posts: visible, comments: visible });
    });
  });

  it("is hidden from a unit in another building, and so is the public one", async () => {
    const { privatePost, publicPost } = await buildingWithEveryViewer();
    const elsewhere = await createBuilding();
    await signInAsUnit(await createUnit(elsewhere.id));

    await expect(postPage(privatePost.id)).rejects.toMatchObject(NOT_FOUND);
    await expect(postPage(publicPost.id)).rejects.toMatchObject(NOT_FOUND);
    expect((await commentOn(publicPost.id)).status).toBe(404);
  });

  it("is on the system page of its building for a system admin who has entered it, and not open to anyone else", async () => {
    const { building, systemAdmin, tenantRep } = await buildingWithEveryViewer();

    await signInAsAdmin(systemAdmin, building.id);
    expectPrivateTitle(pageText(await buildingPage(building.id)), true);

    // From outside the building the page lists no post: entering is what the log records.
    await signInAsAdmin(systemAdmin);
    const outside = pageText(await buildingPage(building.id));
    expect(outside).not.toContain(PUBLIC_TITLE);
    expect(outside).not.toContain(PRIVATE_TITLE);

    await signInAsAdmin(tenantRep);
    await expect(buildingPage(building.id)).rejects.toMatchObject(redirectTo("/admin/login"));
  });

  it("opens for a system admin who has entered the building, and not for one who has entered none", async () => {
    const { building, privatePost, systemAdmin } = await buildingWithEveryViewer();

    await signInAsAdmin(systemAdmin);
    await expect(postPage(privatePost.id)).rejects.toMatchObject(NOT_FOUND);

    await signInAsAdmin(systemAdmin, building.id);
    await expect(postPage(privatePost.id)).resolves.toBeDefined();
  });
});

describe("tenant names and credentials", () => {
  const expectNoSecrets = (text: string) => {
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
  };

  it.each(VIEWERS)("are not loaded by the post, section or dashboard page for $who", async ({ viewer }) => {
    const { publicPost, signInAs } = await buildingWithEveryViewer();
    await signInAs[viewer]();

    for (const page of [() => postPage(publicPost.id), () => sectionPage("issues"), () => DashboardPage()]) {
      const rows = await postRowsReadBy(page);
      // The post, its author's unit and that unit's comment were read.
      expect(rows).toContain(PUBLIC_TITLE);
      expect(rows).toContain('"label":"1A"');
      expectNoSecrets(rows);
    }
  });

  it.each(ADMINS)("are not loaded by the admin dashboard for $who", async ({ viewer }) => {
    const { signInAs } = await buildingWithEveryViewer();
    await signInAs[viewer]();

    const rows = await postRowsReadBy(() => AdminDashboardPage());

    expect(rows).toContain('"label":"1A"');
    expectNoSecrets(rows);
  });

  it("are not loaded by a building's system page", async () => {
    const { building, systemAdmin } = await buildingWithEveryViewer();
    await signInAsAdmin(systemAdmin, building.id);

    const rows = await postRowsReadBy(() => buildingPage(building.id));

    expect(rows).toContain('"label":"1A"');
    expectNoSecrets(rows);
  });

  it("GET /api/admin/posts gives the first name to the tenant side only, and never a credential", async () => {
    const { signInAs } = await buildingWithEveryViewer();
    const firstNames = async () => {
      const response = await adminPosts();
      const text = await response.clone().text();
      expect(text).not.toContain(SECRETS.qrToken);
      expect(text).not.toContain(SECRETS.passwordHash);
      const posts: { unit: { firstName?: string } }[] = await response.json();
      return posts.map((post) => post.unit.firstName);
    };

    await signInAs.tenantRep();
    expect(await firstNames()).toEqual([SECRETS.firstName, SECRETS.firstName]);
    await signInAs.systemAdmin();
    expect(await firstNames()).toEqual([SECRETS.firstName, SECRETS.firstName]);
    await signInAs.mgmtRep();
    expect(await firstNames()).toEqual([undefined]);
  });

  it("GET /api/admin/units tells a management rep neither the QR tokens nor which units have registered", async () => {
    const { signInAs } = await buildingWithEveryViewer();

    await signInAs.mgmtRep();
    const forMgmt: Record<string, unknown>[] = await (await adminUnits()).json();
    await signInAs.tenantRep();
    const forTenantRep: Record<string, unknown>[] = await (await adminUnits()).json();

    expect(forMgmt.map((unit) => unit.label)).toEqual(["1A", "2B"]);
    for (const unit of forMgmt) {
      expect(unit).not.toHaveProperty("qrToken");
      expect(unit).not.toHaveProperty("isRegistered");
    }
    expect(forTenantRep[0]).toMatchObject({ label: "1A", qrToken: SECRETS.qrToken, isRegistered: true });
  });
});

describe("postVisibilityWhere", () => {
  const titlesFor = async (viewer: PostViewer) =>
    (await prisma.post.findMany({ where: postVisibilityWhere(viewer), orderBy: { createdAt: "asc" } })).map((post) => post.title);

  it("gives each kind of viewer the posts of their own building that they may see", async () => {
    const { building, author, neighbour } = await buildingWithEveryViewer();
    const elsewhere = await createBuilding();
    await createPost(await createSection(elsewhere.id), { title: "In another building" });
    const buildingId = building.id;

    expect(await titlesFor({ type: "unit", unitId: author.id, buildingId, since: author.qrTokenCreatedAt })).toEqual([PUBLIC_TITLE, PRIVATE_TITLE]);
    expect(await titlesFor({ type: "unit", unitId: neighbour.id, buildingId, since: neighbour.qrTokenCreatedAt })).toEqual([PUBLIC_TITLE]);
    expect(await titlesFor(adminViewer("tenant_rep", buildingId))).toEqual([PUBLIC_TITLE, PRIVATE_TITLE]);
    expect(await titlesFor(adminViewer("mgmt_rep", buildingId))).toEqual([PUBLIC_TITLE]);
    expect(await titlesFor(adminViewer("system_admin", buildingId))).toEqual([PUBLIC_TITLE, PRIVATE_TITLE]);
    // With no building entered, none: not this building's and not another's.
    expect(await titlesFor(adminViewer("system_admin", null))).toEqual([]);
  });

  it("shows a unit nothing from another building, even a post attributed to it there", async () => {
    const { author } = await buildingWithEveryViewer();
    const elsewhere = await createBuilding();

    expect(await titlesFor({ type: "unit", unitId: author.id, buildingId: elsewhere.id, since: author.qrTokenCreatedAt })).toEqual([]);
  });

  it.each(["tenant_rep", "mgmt_rep"] as const)("shows a %s without a building nothing at all", async (role) => {
    await buildingWithEveryViewer();

    expect(await titlesFor(adminViewer(role, null))).toEqual([]);
  });

  it("answers for one post through canViewPost", async () => {
    const { building, neighbour, privatePost, publicPost } = await buildingWithEveryViewer();
    const viewer: PostViewer = { type: "unit", unitId: neighbour.id, buildingId: building.id, since: neighbour.qrTokenCreatedAt };

    expect(await canViewPost(viewer, publicPost.id)).toBe(true);
    expect(await canViewPost(viewer, privatePost.id)).toBe(false);
    expect(await canViewPost(viewer, "no-such-post")).toBe(false);
    // Prisma treats an undefined filter as no filter at all: that must not read as "yes".
    expect(await canViewPost(viewer, undefined as unknown as string)).toBe(false);
    expect(await canViewPost(viewer, "")).toBe(false);
  });

  it("lets only the tenant side see tenant names", () => {
    expect(canSeeTenantNames(adminViewer("tenant_rep", "b"))).toBe(true);
    expect(canSeeTenantNames(adminViewer("system_admin", null))).toBe(true);
    expect(canSeeTenantNames(adminViewer("mgmt_rep", "b"))).toBe(false);
    expect(canSeeTenantNames({ type: "unit", unitId: "u", buildingId: "b", since: new Date(0) })).toBe(false);
  });
});

describe("a building admin whose building is gone", () => {
  // admins.building_id is set to null when a building is deleted, and several routes read a
  // missing building id as "every building".
  it.each(["tenant_rep", "mgmt_rep"] as const)("is told to sign in by the post and unit lists as a %s", async (role) => {
    await buildingWithEveryViewer();
    await signInAsAdmin(await createAdmin(role, null));

    expect((await adminPosts()).status).toBe(401);
    expect((await adminUnits()).status).toBe(401);
  });

  it("cannot moderate, rotate a QR code or edit a section in any building as a tenant rep", async () => {
    const { author, section, privatePost, publicPost, publicComment } = await buildingWithEveryViewer();
    await signInAsAdmin(await createAdmin("tenant_rep", null));
    const patch = (body: unknown) => apiRequest("/api/admin/posts/x", { method: "PATCH", body });

    expect((await updatePost(patch({ isPinned: false }), withId(publicPost.id))).status).toBe(401);
    expect((await moderatePost(patch({ action: "delete" }), withId(privatePost.id))).status).toBe(401);
    expect((await deletePost(apiRequest("/api/admin/posts/x", { method: "DELETE" }), withId(publicPost.id))).status).toBe(401);
    expect((await deleteComment(apiRequest("/api/admin/comments/x", { method: "DELETE" }), withId(publicComment.id))).status).toBe(401);
    // A new QR token would be a way to sign in as that unit.
    expect((await rotateQrCode(apiRequest("/api/admin/units/x/rotate", { method: "POST" }), withId(author.id))).status).toBe(401);
    expect((await updateSection(apiRequest("/api/admin/sections", { method: "PUT", body: { id: section.id, name: "Renamed" } }))).status).toBe(401);

    expect(await prisma.post.count()).toBe(2);
    expect(await prisma.comment.count()).toBe(2);
    expect(await prisma.unit.findUnique({ where: { id: author.id } })).toMatchObject({ qrToken: SECRETS.qrToken });
    expect(await prisma.section.findUnique({ where: { id: section.id } })).toMatchObject({ name: section.name });
  });
});

describe("moderation by the tenant rep", () => {
  it("still reaches the private posts and the comments of its own building, and no other", async () => {
    const { privatePost, privateComment, signInAs } = await buildingWithEveryViewer();
    const elsewhere = await createBuilding();
    const foreignPost = await createPost(await createSection(elsewhere.id));
    await signInAs.tenantRep();
    const patch = (body: unknown) => apiRequest("/api/admin/posts/x", { method: "PATCH", body });

    expect((await updatePost(patch({ status: "acknowledged" }), withId(privatePost.id))).status).toBe(200);
    expect((await deleteComment(apiRequest("/api/admin/comments/x", { method: "DELETE" }), withId(privateComment.id))).status).toBe(200);
    expect((await moderatePost(patch({ action: "unpin" }), withId(privatePost.id))).status).toBe(200);
    expect((await updatePost(patch({ isPinned: true }), withId(foreignPost.id))).status).toBe(404);
    // A body that is not JSON is a bad request, not a crash.
    expect((await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH" }), withId(privatePost.id))).status).toBe(400);
    expect((await moderatePost(apiRequest("/api/admin/posts/x", { method: "PATCH" }), withId(privatePost.id))).status).toBe(400);
    expect((await deletePost(apiRequest("/api/admin/posts/x", { method: "DELETE" }), withId(privatePost.id))).status).toBe(200);
  });
});
