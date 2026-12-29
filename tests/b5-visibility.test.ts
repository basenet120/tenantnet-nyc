import { describe, expect, it } from "vitest";
import AdminDashboardPage from "@/app/admin/page";
import BuildingDetailPage from "@/app/admin/system/buildings/[buildingId]/page";
import BuildingsListPage from "@/app/admin/system/buildings/page";
import SystemDashboardPage from "@/app/admin/system/page";
import { DELETE as deleteComment } from "@/app/api/admin/comments/[id]/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { DELETE as deletePost, PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { GET as adminPosts } from "@/app/api/admin/posts/route";
import { GET as systemStats } from "@/app/api/admin/system/stats/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { POST as addComment } from "@/app/api/comments/route";
import { DELETE as deleteDraft, PUT as saveDraft } from "@/app/api/posts/[id]/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import { POST as translate } from "@/app/api/translate/route";
import DashboardPage from "@/app/dashboard/page";
import NewPostPage from "@/app/new-post/page";
import PostPage from "@/app/post/[id]/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import type { PostVisibility } from "@/generated/prisma/client";
import { audited, readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canViewPost, postVisibilityWhere, type PostViewer } from "@/lib/post-filters";
import { auditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { elementsNamed, NOT_FOUND, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

// Phase B5: a post has one of four levels of visibility. This file asks every kind of viewer
// about a post at every level, on every page and route that reads posts, and then the routes
// that set a level: creating a post, and changing, posting or deleting a draft.
//
//   building    every unit and every admin of the building
//   admin_only  the unit that wrote it, the tenant rep and a system admin
//   units       the unit that wrote it and the units it names: no admin at all
//   draft       the unit that wrote it, until that unit posts it

const LEVELS = ["building", "admin_only", "units", "draft"] as const satisfies readonly PostVisibility[];
type Level = (typeof LEVELS)[number];

const TITLES: Record<Level, string> = {
  building: "Hallway light is out",
  admin_only: "Rent strike meeting",
  units: "Noise through our shared wall",
  draft: "Not ready to post yet",
};

/**
 * One building in which unit 1A wrote a post at each level, each with one comment of its
 * own. The post to named units names 2B. One of every kind of viewer, and a second building
 * whose section has the same slug.
 */
async function buildingWithEveryLevel() {
  const building = await createBuilding();
  const section = await createSection(building.id, { slug: "issues", hasIssueTracking: true });
  const author = await createUnit(building.id, { label: "1A" });
  const named = await createUnit(building.id, { label: "2B" });
  const other = await createUnit(building.id, { label: "3C" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);

  const elsewhere = await createBuilding();
  await createSection(elsewhere.id, { slug: "issues" });
  const elsewhereUnit = await createUnit(elsewhere.id, { label: "2B" });
  const elsewhereRep = await createAdmin("tenant_rep", elsewhere.id);

  const posts = {} as Record<Level, Awaited<ReturnType<typeof createPost>>>;
  const comments = {} as Record<Level, Awaited<ReturnType<typeof createComment>>>;
  for (const level of LEVELS) {
    posts[level] = await createPost(section, {
      unitId: author.id,
      title: TITLES[level],
      body: `Body of: ${TITLES[level]}`,
      visibility: level,
      // An open issue where an admin can see it: a draft and a post to named units have no status.
      status: level === "building" || level === "admin_only" ? "reported" : null,
      ...(level === "units" && { recipients: { create: [{ unitId: named.id }] } }),
    });
    // No route puts a comment on a draft; a row made by hand shows that the rule would hide it too.
    comments[level] = await createComment(posts[level].id, { unitId: author.id, body: `Comment on: ${TITLES[level]}` });
  }

  const signInAs = {
    author: () => signInAsUnit(author),
    named: () => signInAsUnit(named),
    other: () => signInAsUnit(other),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdmin: () => signInAsAdmin(systemAdmin, building.id),
    systemAdminOutside: () => signInAsAdmin(systemAdmin),
    elsewhere: () => signInAsUnit(elsewhereUnit),
    elsewhereRep: () => signInAsAdmin(elsewhereRep),
    anonymous: async () => signOut(),
  };
  return { building, section, author, named, other, tenantRep, mgmtRep, systemAdmin, elsewhere, elsewhereUnit, elsewhereRep, posts, comments, signInAs };
}

type World = Awaited<ReturnType<typeof buildingWithEveryLevel>>;
type Viewer = keyof World["signInAs"];

// Who sees which level: the table in the pull request, as data. Every test below reads it.
const VIEWERS: { viewer: Viewer; who: string; sees: readonly Level[] }[] = [
  { viewer: "author", who: "the unit that wrote it", sees: ["building", "admin_only", "units", "draft"] },
  { viewer: "named", who: "a unit it names", sees: ["building", "units"] },
  { viewer: "other", who: "another unit of the building", sees: ["building"] },
  { viewer: "tenantRep", who: "the tenant rep", sees: ["building", "admin_only"] },
  { viewer: "mgmtRep", who: "a management rep", sees: ["building"] },
  { viewer: "systemAdmin", who: "a system admin who has entered the building", sees: ["building", "admin_only"] },
  // Entering a building is recorded in its admin log: from outside, no post is shown.
  { viewer: "systemAdminOutside", who: "a system admin who has entered no building", sees: [] },
  { viewer: "elsewhere", who: "a unit of another building", sees: [] },
  { viewer: "elsewhereRep", who: "the tenant rep of another building", sees: [] },
  { viewer: "anonymous", who: "someone who is not signed in", sees: [] },
];

const CELLS = VIEWERS.flatMap(({ viewer, who, sees }) => LEVELS.map((level) => ({ viewer, who, level, sees: sees.includes(level) })));
const SIGNED_IN = VIEWERS.filter(({ viewer }) => viewer !== "anonymous");
const ADMINS_INSIDE = VIEWERS.filter(({ viewer }) => viewer === "tenantRep" || viewer === "mgmtRep" || viewer === "systemAdmin");

/** The viewer as code without a session builds it: the digest and the notifications do. */
function viewerOf(w: World, viewer: Viewer): PostViewer {
  const buildingId = w.building.id;
  switch (viewer) {
    case "author":
      return { type: "unit", unitId: w.author.id, buildingId, since: w.author.qrTokenCreatedAt };
    case "named":
      return { type: "unit", unitId: w.named.id, buildingId, since: w.named.qrTokenCreatedAt };
    case "other":
      return { type: "unit", unitId: w.other.id, buildingId, since: w.other.qrTokenCreatedAt };
    case "tenantRep":
      return adminViewer("tenant_rep", buildingId);
    case "mgmtRep":
      return adminViewer("mgmt_rep", buildingId);
    case "systemAdmin":
      return adminViewer("system_admin", buildingId);
    case "systemAdminOutside":
      return adminViewer("system_admin", null);
    case "elsewhere":
      return { type: "unit", unitId: w.elsewhereUnit.id, buildingId: w.elsewhere.id, since: w.elsewhereUnit.qrTokenCreatedAt };
    case "elsewhereRep":
      return adminViewer("tenant_rep", w.elsewhere.id);
    case "anonymous":
      throw new Error("Nobody is looking");
  }
}

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const postPage = (id: string) => PostPage({ params: Promise.resolve({ id }) });
const sectionPage = (slug: string, status?: string) =>
  SectionFeedPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({ status }) });
const buildingPage = (buildingId: string) => BuildingDetailPage({ params: Promise.resolve({ buildingId }) });
const newPostPage = (query: { section?: string; draft?: string } = {}) => NewPostPage({ searchParams: Promise.resolve(query) });
const commentOn = (postId: string) => addComment(apiRequest("/api/comments", { body: { postId, content: "Thanks for flagging this." } }));
const translation = (sourceType: string, sourceId: string) => translate(apiRequest("/api/translate", { body: { toLang: "es", sourceType, sourceId } }));
const titlesIn = (text: string) => LEVELS.filter((level) => text.includes(TITLES[level]));

/** Does the request and says which rows it added, removed or changed, in any table. */
async function changesBy(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { response, changes: rowsChanged(before, await everyRow()) };
}

describe("postVisibilityWhere, for a post at each level", () => {
  it.each(SIGNED_IN)("gives $who exactly the levels that viewer may see", async ({ viewer, sees }) => {
    const w = await buildingWithEveryLevel();

    const visible = await prisma.post.findMany({ where: postVisibilityWhere(viewerOf(w, viewer)), select: { title: true } });

    expect(titlesIn(visible.map((post) => post.title).join("\n"))).toEqual(sees);
    expect(visible).toHaveLength(sees.length);
  });

  it.each(CELLS.filter(({ viewer }) => viewer !== "anonymous"))("answers $sees to canViewPost for $who and a $level post", async ({ viewer, level, sees }) => {
    const w = await buildingWithEveryLevel();

    expect(await canViewPost(viewerOf(w, viewer), w.posts[level].id)).toBe(sees);
  });

  it("counts a named unit only on a post whose level is units", async () => {
    const w = await buildingWithEveryLevel();
    // Rows left on posts of the other levels, as a draft that was once addressed would leave.
    for (const level of ["admin_only", "draft"] as const) {
      await prisma.postRecipient.create({ data: { postId: w.posts[level].id, unitId: w.named.id } });
    }

    const visible = await prisma.post.findMany({ where: postVisibilityWhere(viewerOf(w, "named")), select: { title: true } });

    expect(titlesIn(visible.map((post) => post.title).join("\n"))).toEqual(["building", "units"]);
  });

  it("does not let a unit named in another building's post see it", async () => {
    const w = await buildingWithEveryLevel();
    // A row no route would write: the unit named belongs to the other building.
    await prisma.postRecipient.create({ data: { postId: w.posts.units.id, unitId: w.elsewhereUnit.id } });

    expect(await canViewPost(viewerOf(w, "elsewhere"), w.posts.units.id)).toBe(false);
  });

  it("gives a role it does not know a management rep's view", async () => {
    const w = await buildingWithEveryLevel();
    const stranger = { type: "admin", role: "board_member", buildingId: w.building.id } as unknown as PostViewer;

    const visible = await prisma.post.findMany({ where: postVisibilityWhere(stranger), select: { title: true } });

    expect(visible.map((post) => post.title)).toEqual([TITLES.building]);
  });

  it.each(["tenant_rep", "mgmt_rep"] as const)("still shows a %s without a building nothing at all", async (role) => {
    await buildingWithEveryLevel();

    expect(await prisma.post.count({ where: postVisibilityWhere(adminViewer(role, null)) })).toBe(0);
  });
});

describe.each(VIEWERS)("a post at each level, for $who", ({ viewer, sees }) => {
  it.each(LEVELS)("on its own page: %s", async (level) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const page = postPage(w.posts[level].id);

    if (viewer === "anonymous") await expect(page).rejects.toMatchObject(redirectTo("/"));
    else if (sees.includes(level)) expect(pageText(await page)).toContain(TITLES[level]);
    else await expect(page).rejects.toMatchObject(NOT_FOUND);
  });

  it("on the section page and the dashboard", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    if (viewer === "anonymous" || viewer === "systemAdminOutside") {
      const to = redirectTo(viewer === "anonymous" ? "/" : "/admin/system");
      await expect(sectionPage("issues")).rejects.toMatchObject(to);
      await expect(DashboardPage()).rejects.toMatchObject(to);
      return;
    }

    expect(titlesIn(pageText(await sectionPage("issues")))).toEqual(sees);
    // The filter by status must not open another way in. Only these two levels have a status.
    expect(titlesIn(pageText(await sectionPage("issues", "reported")))).toEqual(sees.filter((level) => level === "building" || level === "admin_only"));
    expect(titlesIn(pageText(await DashboardPage()))).toEqual(sees);
    // Nothing more was read from the database than was shown.
    expect(titlesIn(await rowsReadBy(() => DashboardPage()))).toEqual(sees);
    expect(titlesIn(await rowsReadBy(() => sectionPage("issues")))).toEqual(sees);
  });

  it.each(LEVELS)("when commenting on it: %s", async (level) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const { response, changes } = await changesBy(() => commentOn(w.posts[level].id));

    // A draft takes no comment, even from the unit that wrote it.
    const expected = viewer === "anonymous" ? 401 : !sees.includes(level) ? 404 : level === "draft" ? 409 : 200;
    expect(response.status).toBe(expected);
    expect(changes.map(({ table }) => table)).toEqual(expected === 200 ? ["comments"] : []);
    expect(await response.text()).not.toContain(TITLES[level]);
  });

  it.each(LEVELS)("when asking for a translation of its title, its body or a comment on it: %s", async (level) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const responses = [
      await translation("post_title", w.posts[level].id),
      await translation("post_body", w.posts[level].id),
      await translation("comment_body", w.comments[level].id),
    ];

    const expected = viewer === "anonymous" ? 401 : sees.includes(level) ? 200 : 404;
    expect(responses.map((response) => response.status)).toEqual([expected, expected, expected]);
    const text = (await Promise.all(responses.map((response) => response.text()))).join("\n");
    if (expected === 200) expect(text).toContain(TITLES[level]);
    else expect(text).not.toContain(TITLES[level]);
  });
});

describe.each(ADMINS_INSIDE)("a post at each level, for $who", ({ viewer, sees }) => {
  it("is counted and listed on the admin dashboard only at the levels that admin may see", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const page = await AdminDashboardPage();

    expect(titlesIn(pageText(page))).toEqual(sees);
    // Open issues, posts today, total posts. Every post an admin can see is an open issue here.
    expect(elementsNamed(page, "StatCard").map((card) => card.value)).toEqual([sees.length, sees.length, sees.length]);
  });

  it("is returned by GET /api/admin/posts only at those levels", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const response = await adminPosts();

    expect(response.status).toBe(200);
    expect(titlesIn(await response.text())).toEqual(sees);
  });

  it("is counted, with its comment, by GET /api/admin/units only at those levels", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const units: { id: string; _count: { posts: number; comments: number } }[] = await (await adminUnits()).json();

    expect(units.find((unit) => unit.id === w.author.id)?._count).toEqual({ posts: sees.length, comments: sees.length });
  });
});

describe("a post to named units, and a draft", () => {
  it("are not on the system pages, in a list or in a count, for a system admin inside or outside the building", async () => {
    const w = await buildingWithEveryLevel();
    await createPost(await createSection(w.elsewhere.id), { title: "Elsewhere, a draft", visibility: "draft", unitId: w.elsewhereUnit.id });

    // The list is for a system admin who has entered the building. The counts are the same outside.
    for (const [signIn, listed] of [[w.signInAs.systemAdmin, ["building", "admin_only"]], [w.signInAs.systemAdminOutside, []]] as const) {
      await signIn();

      const building = pageText(await buildingPage(w.building.id));
      expect(titlesIn(building)).toEqual(listed);
      // The building's own count of posts: the two a system admin may open, not all four.
      // (pageText reads class names as well: they stand between the number and its label.)
      expect(/ (\d+) text-xs \S+ uppercase Posts /.exec(building)?.[1]).toBe("2");
      expect(titlesIn(await rowsReadBy(() => buildingPage(w.building.id)))).toEqual(listed);

      // Every building: two posts here and none that can be opened in the other.
      expect(/ Total Posts mt-1 font-display text-3xl text-offwhite (\d+) /.exec(pageText(await SystemDashboardPage()))?.[1]).toBe("2");
      expect(pageText(await SystemDashboardPage())).toMatch(/\bPosts: 2\b/);
      expect(pageText(await BuildingsListPage())).toMatch(/\bPosts: 2\b/);
      expect(pageText(await BuildingsListPage())).toMatch(/\bPosts: 0\b/);
      // The same number from the route that counts for the whole platform.
      expect(await (await systemStats()).json()).toMatchObject({ posts: 2 });
    }
  });

  const patch = (body: unknown) => apiRequest("/api/admin/posts/x", { method: "PATCH", body });
  const remove = () => apiRequest("/api/admin/posts/x", { method: "DELETE" });
  const MODERATION: [string, (w: World, level: Level) => Promise<Response>][] = [
    ["PATCH /api/admin/posts/[id] (pin)", (w, level) => updatePost(patch({ isPinned: true }), withId(w.posts[level].id))],
    ["PATCH /api/admin/posts/[id] (status)", (w, level) => updatePost(patch({ status: "fixed" }), withId(w.posts[level].id))],
    ["DELETE /api/admin/posts/[id]", (w, level) => deletePost(remove(), withId(w.posts[level].id))],
    ["PATCH /api/admin/posts/[id]/moderate (pin)", (w, level) => moderatePost(patch({ action: "pin" }), withId(w.posts[level].id))],
    ["PATCH /api/admin/posts/[id]/moderate (status)", (w, level) => moderatePost(patch({ action: "status", value: "fixed" }), withId(w.posts[level].id))],
    ["PATCH /api/admin/posts/[id]/moderate (delete)", (w, level) => moderatePost(patch({ action: "delete" }), withId(w.posts[level].id))],
    ["DELETE /api/admin/comments/[id]", (w, level) => deleteComment(apiRequest("/api/admin/comments/x", { method: "DELETE" }), withId(w.comments[level].id))],
  ];
  const MODERATORS = [
    { viewer: "tenantRep", status: 404 },
    { viewer: "systemAdmin", status: 404 },
    { viewer: "systemAdminOutside", status: 404 },
    { viewer: "mgmtRep", status: 403 },
    { viewer: "author", status: 401 },
    { viewer: "anonymous", status: 401 },
  ] as const;

  const ATTEMPTS = MODERATION.flatMap(([name, attempt]) => (["units", "draft"] as const).map((level) => ({ name, attempt, level })));

  describe.each(MODERATORS)("cannot be moderated by $viewer", ({ viewer, status }) => {
    it.each(ATTEMPTS)("$name on the $level post is refused, changes nothing and records nothing", async ({ attempt, level }) => {
      const w = await buildingWithEveryLevel();
      await w.signInAs[viewer]();

      const { response, changes } = await changesBy(() => attempt(w, level));

      expect(response.status).toBe(status);
      expect(changes).toEqual([]);
      expect(await response.text()).not.toContain(TITLES[level]);
    });
  });

  it.each(["tenantRep", "systemAdmin", "systemAdminOutside"] as const)("can have nothing recorded about them in the audit log by %s", async (viewer) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();
    const session = await getSession();
    if (session?.type !== "admin") throw new Error("Expected an admin's session");

    for (const level of ["units", "draft"] as const) {
      await expect(audited(session, (_, record) => record({ kind: "post_pinned", postId: w.posts[level].id }))).rejects.toThrow(/not there for this admin/);
    }
    expect(await auditEntries()).toEqual([]);
  });

  it("an admin-only post is still moderated by the tenant rep, and what is recorded about it is restricted", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.tenantRep();

    const response = await moderatePost(patch({ action: "pin" }), withId(w.posts.admin_only.id));

    expect(response.status).toBe(200);
    expect(await auditEntries()).toMatchObject([{ kind: "post_pinned", postId: w.posts.admin_only.id, unitId: w.author.id, restricted: true }]);
    // The unit named on another post is no closer to this one than any other unit.
    await w.signInAs.named();
    const log = await readAuditLog((await getSession())!);
    expect(log?.lines).toMatchObject([{ kind: "post_pinned", details: null, post: null }]);
    await w.signInAs.author();
    expect((await readAuditLog((await getSession())!))?.lines).toMatchObject([{ details: { author: { unit: "1A" } }, post: { id: w.posts.admin_only.id } }]);
  });
});

describe("the page of a post", () => {
  it("names the units a post is addressed to, to its author and to each of them", async () => {
    const w = await buildingWithEveryLevel();
    await prisma.postRecipient.create({ data: { postId: w.posts.units.id, unitId: w.other.id } });

    for (const viewer of ["author", "named", "other"] as const) {
      await w.signInAs[viewer]();
      const text = pageText(await postPage(w.posts.units.id));
      expect(text).toContain("Chosen units");
      expect(text).toContain("Unit 2B");
      expect(text).toContain("Unit 3C");
    }
  });

  it("reads the label of a named unit and nothing else about it", async () => {
    const w = await buildingWithEveryLevel();
    await prisma.unit.update({
      where: { id: w.named.id },
      data: { firstName: "Adalheid", lastName: "Lovelace-Tenant", email: "adalheid@example.test", phone: "212-555-0100", passwordHash: "hash-of-2b", qrToken: "token-of-2b" },
    });
    await w.signInAs.author();

    const read = await rowsReadBy(() => postPage(w.posts.units.id));

    // Its label, and that is all of it: not even whether anyone has registered it.
    expect(read).toContain('"recipients":[{"unit":{"label":"2B"}}]');
    for (const secret of ["Adalheid", "Lovelace-Tenant", "adalheid@example.test", "212-555-0100", "hash-of-2b", "token-of-2b", w.named.id]) {
      expect(read).not.toContain(secret);
    }
  });

  it("says at which level a post is, for the levels that are not the whole building", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    expect(pageText(await postPage(w.posts.admin_only.id))).toContain("Tenant rep only");
    expect(pageText(await postPage(w.posts.units.id))).toContain("Chosen units");
    expect(pageText(await postPage(w.posts.draft.id))).toContain("Draft");
    const building = pageText(await postPage(w.posts.building.id));
    for (const label of ["Tenant rep only", "Chosen units", "Draft"]) expect(building).not.toContain(label);
  });

  it("offers a draft's author to change, post or delete it, and takes no comment on it", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const draft = await postPage(w.posts.draft.id);
    const posted = await postPage(w.posts.units.id);

    expect(elementsNamed(draft, "DraftActions")).toEqual([{ postId: w.posts.draft.id }]);
    expect(elementsNamed(draft, "CommentForm")).toEqual([]);
    expect(pageText(draft)).toContain(`/new-post?draft=${w.posts.draft.id}`);
    expect(elementsNamed(posted, "DraftActions")).toEqual([]);
    expect(elementsNamed(posted, "CommentForm")).toEqual([{ postId: w.posts.units.id }]);
  });

  it("gives the cards on the section page and the dashboard each post's level", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    for (const page of [await sectionPage("issues"), await DashboardPage()]) {
      const levels = Object.fromEntries(elementsNamed(page, "PostCard").map((card) => [card.title, card.visibility]));
      expect(levels).toEqual({ [TITLES.building]: "building", [TITLES.admin_only]: "admin_only", [TITLES.units]: "units", [TITLES.draft]: "draft" });
    }
  });

});

// ─── Creating a post at a level ──────────────────────────────────────────────

const LEAK = { title: "Leak under the sink", content: "Water is coming through the ceiling." };
const create = (body: unknown) => createPostRoute(apiRequest("/api/posts", { body }));
const save = (id: string, body: unknown) => saveDraft(apiRequest(`/api/posts/${id}`, { method: "PUT", body }), withId(id));
const discard = (id: string) => deleteDraft(apiRequest(`/api/posts/${id}`, { method: "DELETE" }), withId(id));
const storedPost = (id: string) =>
  prisma.post.findUnique({ where: { id }, include: { recipients: { select: { unitId: true } }, images: { select: { url: true } } } });

describe("POST /api/posts", () => {
  it("opens a post to the building when no level is given", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const { id } = await (await create({ ...LEAK, sectionId: w.section.id })).json();

    expect(await storedPost(id)).toMatchObject({ visibility: "building", status: "reported", recipients: [] });
  });

  it.each(["building", "admin_only", "draft"] as const)("stores a unit's post at the level %s", async (level) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const response = await create({ ...LEAK, sectionId: w.section.id, visibility: level });

    expect(response.status).toBe(200);
    const { id } = await response.json();
    // A draft is no open issue: nobody has been told of it.
    expect(await storedPost(id)).toMatchObject({ visibility: level, unitId: w.author.id, recipients: [], status: level === "draft" ? null : "reported" });
    // An admin's post is a bulletin, at any level: it is never an issue.
    await w.signInAs.tenantRep();
    if (level !== "draft") {
      const bulletin = await (await create({ ...LEAK, sectionId: w.section.id, visibility: level })).json();
      expect(await storedPost(bulletin.id)).toMatchObject({ visibility: level, adminId: w.tenantRep.id, status: null });
    }
  });

  it("stores a post to named units with the units it names, each once, and never its own unit", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const response = await create({ ...LEAK, sectionId: w.section.id, visibility: "units", recipientUnitIds: [w.named.id, w.other.id, w.named.id, w.author.id] });

    expect(response.status).toBe(200);
    const post = await storedPost((await response.json()).id);
    // No status, in a section that tracks issues: no admin could ever acknowledge it.
    expect(post).toMatchObject({ visibility: "units", status: null });
    expect(post?.recipients.map((recipient) => recipient.unitId).sort()).toEqual([w.named.id, w.other.id].sort());
  });

  it("names a unit whether or not anyone has registered it, and tells the author nothing about that", async () => {
    const w = await buildingWithEveryLevel();
    const empty = await createUnit(w.building.id, { label: "4D", isRegistered: false });
    await w.signInAs.author();

    const forRegistered = await create({ ...LEAK, sectionId: w.section.id, visibility: "units", recipientUnitIds: [w.named.id] });
    const forEmpty = await create({ ...LEAK, sectionId: w.section.id, visibility: "units", recipientUnitIds: [empty.id] });

    expect([forRegistered.status, forEmpty.status]).toEqual([200, 200]);
    expect(Object.keys(await forEmpty.json())).toEqual(Object.keys(await forRegistered.json()));
  });

  it.each([
    ["a level that does not exist", { visibility: "secret" }],
    ["the old name of the admin-only level", { visibility: "private" }],
    ["the old name of the building level", { visibility: "public" }],
    ["a level in capitals", { visibility: "Draft" }],
    ["a level that is not text", { visibility: ["draft"] }],
    ["named units without any unit", { visibility: "units" }],
    ["named units with an empty list", { visibility: "units", recipientUnitIds: [] }],
    ["named units that are not a list", { visibility: "units", recipientUnitIds: "all" }],
    ["a named unit that is not an id", { visibility: "units", recipientUnitIds: [{ id: "x" }] }],
    ["a named unit with a NUL character", { visibility: "units", recipientUnitIds: ["unit\0"] }],
  ])("refuses %s, and stores nothing", async (_, change) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const { response, changes } = await changesBy(() => create({ ...LEAK, sectionId: w.section.id, ...change }));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it("refuses to name only the author's own unit", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const { response, changes } = await changesBy(() => create({ ...LEAK, sectionId: w.section.id, visibility: "units", recipientUnitIds: [w.author.id] }));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it.each(["building", "admin_only", "draft"] as const)("refuses named units on a post whose level is %s: it would reach more or fewer readers than its author meant", async (level) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const { response, changes } = await changesBy(() => create({ ...LEAK, sectionId: w.section.id, visibility: level, recipientUnitIds: [w.named.id] }));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it("answers the same for a unit that does not exist and for a unit of another building, and stores nothing", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();
    const naming = (unitId: string) => changesBy(() => create({ ...LEAK, sectionId: w.section.id, visibility: "units", recipientUnitIds: [w.named.id, unitId] }));

    const missing = await naming("no-such-unit");
    const foreign = await naming(w.elsewhereUnit.id);

    expect([missing.response.status, foreign.response.status]).toEqual([404, 404]);
    expect(await foreign.response.text()).toBe(await missing.response.text());
    expect([...missing.changes, ...foreign.changes]).toEqual([]);
  });

  it("refuses a list of more than 500 named units before looking any of them up", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();
    const naming = (count: number) =>
      create({ ...LEAK, sectionId: w.section.id, visibility: "units", recipientUnitIds: Array.from({ length: count }, (_, n) => `unit-${n}`) });

    // 500 are looked up and not found; one more is refused as a request, whatever it names.
    expect((await naming(500)).status).toBe(404);
    expect((await naming(501)).status).toBe(400);
  });

  it.each(["tenantRep", "systemAdmin"] as const)("lets %s post to the building or to the tenant side's admins, and at no other level", async (viewer) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();
    const posting = (body: object) => changesBy(() => create({ ...LEAK, sectionId: w.section.id, ...body }));

    expect((await posting({ visibility: "building" })).response.status).toBe(200);
    expect((await posting({ visibility: "admin_only" })).response.status).toBe(200);
    const draft = await posting({ visibility: "draft" });
    const named = await posting({ visibility: "units", recipientUnitIds: [w.named.id] });

    expect([draft.response.status, named.response.status]).toEqual([400, 400]);
    expect([...draft.changes, ...named.changes]).toEqual([]);
  });

  it("is still refused for a management rep at every level, with the same answer", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.mgmtRep();

    for (const level of LEVELS) {
      const { response, changes } = await changesBy(() => create({ ...LEAK, sectionId: w.section.id, visibility: level, recipientUnitIds: [w.named.id] }));
      expect(response.status).toBe(403);
      expect(changes).toEqual([]);
    }
  });
});

// ─── A draft: changed, posted or deleted by the unit that wrote it ───────────

describe("a draft", () => {
  const draftBy = async (w: World, fields: object = {}) =>
    createPost(w.section, { unitId: w.author.id, title: "Half a thought", body: "To be finished.", visibility: "draft", ...fields });

  it("is changed by its author: title, text and section, and it stays a draft that nobody else sees", async () => {
    const w = await buildingWithEveryLevel();
    const quiet = await createSection(w.building.id, { slug: "community" });
    const draft = await draftBy(w);
    await w.signInAs.author();

    const response = await save(draft.id, { title: "A whole thought", content: "Finished now.", sectionId: quiet.id, visibility: "draft" });

    expect(response.status).toBe(200);
    expect(await storedPost(draft.id)).toMatchObject({ title: "A whole thought", body: "Finished now.", sectionId: quiet.id, visibility: "draft", status: null, recipients: [] });
    expect(await canViewPost(viewerOf(w, "tenantRep"), draft.id)).toBe(false);
    expect(await canViewPost(viewerOf(w, "other"), draft.id)).toBe(false);
  });

  it.each(["building", "admin_only", "units"] as const)("is posted at the level %s by its author, dated from that moment, and an open issue where an admin can see it", async (level) => {
    const w = await buildingWithEveryLevel();
    const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    // The unit has had its door code for longer than that: a draft is its account's.
    await prisma.unit.update({ where: { id: w.author.id }, data: { qrTokenCreatedAt: new Date(lastMonth.getTime() - 1) } });
    const draft = await draftBy(w, { createdAt: lastMonth });
    await w.signInAs.author();
    const before = Date.now();

    const response = await save(draft.id, {
      title: draft.title,
      content: draft.body,
      sectionId: w.section.id,
      visibility: level,
      ...(level === "units" && { recipientUnitIds: [w.named.id] }),
    });

    expect(response.status).toBe(200);
    const post = await storedPost(draft.id);
    expect(post).toMatchObject({ visibility: level, status: level === "units" ? null : "reported", unitId: w.author.id });
    expect(post?.recipients).toEqual(level === "units" ? [{ unitId: w.named.id }] : []);
    // Nobody could read it before now, so it is not dated before now.
    expect(post!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(await canViewPost(viewerOf(w, "named"), draft.id)).toBe(level !== "admin_only");
    expect(await canViewPost(viewerOf(w, "tenantRep"), draft.id)).toBe(level !== "units");
  });

  it("keeps the date it was saved on for as long as it stays a draft", async () => {
    const w = await buildingWithEveryLevel();
    const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    // The unit has had its door code for longer than that: a draft is its account's.
    await prisma.unit.update({ where: { id: w.author.id }, data: { qrTokenCreatedAt: new Date(lastMonth.getTime() - 1) } });
    const draft = await draftBy(w, { createdAt: lastMonth });
    await w.signInAs.author();

    await save(draft.id, { title: "Still thinking", content: "Not yet.", sectionId: w.section.id, visibility: "draft" });

    expect((await storedPost(draft.id))?.createdAt).toEqual(lastMonth);
  });

  it("cannot be changed once it is posted: the level of a post is fixed", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    for (const level of ["building", "admin_only", "units"] as const) {
      for (const to of LEVELS) {
        const { response, changes } = await changesBy(() =>
          save(w.posts[level].id, { title: "Changed", content: "Changed.", sectionId: w.section.id, visibility: to, ...(to === "units" && { recipientUnitIds: [w.other.id] }) }),
        );
        expect(response.status).toBe(409);
        expect(changes).toEqual([]);
      }
      const removal = await changesBy(() => discard(w.posts[level].id));
      expect(removal.response.status).toBe(409);
      expect(removal.changes).toEqual([]);
      // Refused before what was sent is read: nothing of it is checked, counted or translated.
      expect((await save(w.posts[level].id, { title: "" })).status).toBe(409);
    }
  });

  it("is all that this route changes: a post by another unit is not found, even one the caller can read", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.named();
    const body = { title: "Taken over", content: "Not mine.", sectionId: w.section.id, visibility: "draft" };

    for (const level of ["building", "units"] as const) {
      const change = await changesBy(() => save(w.posts[level].id, body));
      const removal = await changesBy(() => discard(w.posts[level].id));
      // 404, not the 409 its author gets: only the author is told what can be done with it.
      expect([change.response.status, removal.response.status]).toEqual([404, 404]);
      expect([...change.changes, ...removal.changes]).toEqual([]);
    }
  });

  const OUTSIDERS = [
    { viewer: "named", status: 404 },
    { viewer: "other", status: 404 },
    { viewer: "tenantRep", status: 404 },
    { viewer: "systemAdmin", status: 404 },
    { viewer: "systemAdminOutside", status: 404 },
    { viewer: "mgmtRep", status: 403 },
    { viewer: "elsewhere", status: 404 },
    { viewer: "elsewhereRep", status: 404 },
    { viewer: "anonymous", status: 401 },
  ] as const;

  it.each(OUTSIDERS)("is not changed, posted or deleted by $viewer, who is not told it exists", async ({ viewer, status }) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();
    const body = { title: "Taken over", content: "Not mine.", sectionId: w.section.id, visibility: "building" };

    const onDraft = await changesBy(() => save(w.posts.draft.id, body));
    const onNothing = await save("no-such-post", body);
    const removal = await changesBy(() => discard(w.posts.draft.id));
    const removalOfNothing = await discard("no-such-post");

    expect([onDraft.response.status, removal.response.status]).toEqual([status, status]);
    expect([...onDraft.changes, ...removal.changes]).toEqual([]);
    // The answer for a draft that is there is the answer for one that is not.
    expect(await onDraft.response.text()).toBe(await onNothing.text());
    expect(await removal.response.text()).toBe(await removalOfNothing.text());
    expect(onNothing.status).toBe(status);
  });

  it("is deleted by its author, with its photos, its named units and the translations made of it", async () => {
    const w = await buildingWithEveryLevel();
    const draft = await draftBy(w, { images: { create: [{ url: "https://example.test/photo.jpg" }] }, recipients: { create: [{ unitId: w.named.id }] } });
    for (const sourceType of ["post_title", "post_body"]) {
      await prisma.translation.create({ data: { lang: "es", sourceType, sourceId: draft.id, sourceHash: "a-hash", content: "Medio pensamiento" } });
    }
    const kept = await prisma.translation.create({ data: { lang: "es", sourceType: "post_title", sourceId: w.posts.building.id, sourceHash: "a-hash", content: "La luz" } });
    await w.signInAs.author();

    const { response, changes } = await changesBy(() => discard(draft.id));

    expect(response.status).toBe(200);
    expect(changes.map(({ table, change }) => `${change} ${table}`).sort()).toEqual([
      "removed images",
      "removed post_recipients",
      "removed posts",
      "removed translations",
      "removed translations",
    ]);
    expect(await prisma.translation.findMany()).toEqual([kept]);
    // What its author does with a draft is nobody's business: nothing is recorded.
    expect(await auditEntries()).toEqual([]);
  });

  it("drops the translations made of its old text when its text is changed", async () => {
    const w = await buildingWithEveryLevel();
    const draft = await draftBy(w);
    await prisma.translation.create({ data: { lang: "es", sourceType: "post_body", sourceId: draft.id, sourceHash: "old-hash", content: "Por terminar." } });
    await w.signInAs.author();

    await save(draft.id, { title: "Half a thought", content: "Rewritten.", sectionId: w.section.id, visibility: "draft" });

    expect(await prisma.translation.count({ where: { sourceId: draft.id } })).toBe(0);
  });

  it.each([
    ["no title", { title: " " }],
    ["no text", { content: "" }],
    ["a title that is too long", { title: "t".repeat(201) }],
    ["a level that does not exist", { visibility: "secret" }],
    ["named units without any unit", { visibility: "units" }],
    ["a body that is not JSON", null],
  ])("is left as it was by a change with %s", async (_, change) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();
    const body = change === null ? undefined : { title: "A whole thought", content: "Finished now.", sectionId: w.section.id, visibility: "draft", ...change };

    const { response, changes } = await changesBy(() =>
      body === undefined
        ? saveDraft(new Request("http://localhost:3000/api/posts/x", { method: "PUT", body: "{ not json", headers: { "x-forwarded-for": "10.9.9.9" } }), withId(w.posts.draft.id))
        : save(w.posts.draft.id, body),
    );

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it("cannot be moved into a section of another building, or addressed to one of its units", async () => {
    const w = await buildingWithEveryLevel();
    const foreignSection = await createSection(w.elsewhere.id);
    await w.signInAs.author();
    const body = { title: "A whole thought", content: "Finished now.", sectionId: w.section.id, visibility: "draft" };

    const moved = await changesBy(() => save(w.posts.draft.id, { ...body, sectionId: foreignSection.id }));
    const addressed = await changesBy(() => save(w.posts.draft.id, { ...body, visibility: "units", recipientUnitIds: [w.elsewhereUnit.id] }));

    expect([moved.response.status, addressed.response.status]).toEqual([404, 404]);
    expect([...moved.changes, ...addressed.changes]).toEqual([]);
  });

  it("takes 60 changes an hour from one unit, then asks it to wait", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();
    const body = { title: "A whole thought", content: "Finished now.", sectionId: w.section.id, visibility: "draft" };
    for (let n = 0; n < 60; n++) expect((await save(w.posts.draft.id, body)).status).toBe(200);

    const blocked = await save(w.posts.draft.id, body);

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toMatch(/^\d+$/);
    // The limit is the unit's own: another unit's draft is still saved.
    const theirs = await createPost(w.section, { unitId: w.other.id, visibility: "draft" });
    await w.signInAs.other();
    expect((await save(theirs.id, body)).status).toBe(200);
  });
});

// ─── The page a post is written on ───────────────────────────────────────────

describe("the new-post page", () => {
  const form = async (query?: { section?: string; draft?: string }) => elementsNamed(await newPostPage(query), "NewPostForm")[0];

  it("offers a unit the four levels and the other units of its building, by label", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    const props = await form();

    expect(props.levels).toEqual(["building", "admin_only", "units", "draft"]);
    expect(props.units).toEqual([
      { id: w.named.id, label: "2B" },
      { id: w.other.id, label: "3C" },
    ]);
    expect(props.draft).toBeNull();
  });

  it("lists a unit nobody has registered like any other, and reads nothing of a unit but its label", async () => {
    const w = await buildingWithEveryLevel();
    await createUnit(w.building.id, { label: "4D", isRegistered: false });
    await prisma.unit.update({
      where: { id: w.named.id },
      data: { firstName: "Adalheid", email: "adalheid@example.test", phone: "212-555-0100", passwordHash: "hash-of-2b", qrToken: "token-of-2b" },
    });
    await w.signInAs.author();

    const props = await form();
    const read = await rowsReadBy(() => newPostPage());

    expect((props.units as { label: string }[]).map((unit) => unit.label)).toEqual(["2B", "3C", "4D"]);
    expect(Object.keys((props.units as object[])[2])).toEqual(["id", "label"]);
    // The session row carries the caller's own unit: its registration is all that may appear.
    expect(read.match(/isRegistered/g) ?? []).toHaveLength(1);
    for (const secret of ["Adalheid", "adalheid@example.test", "212-555-0100", "hash-of-2b", "token-of-2b"]) expect(read).not.toContain(secret);
  });

  it.each(["tenantRep", "systemAdmin"] as const)("offers %s the two levels an admin posts at, and no list of units", async (viewer) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    const props = await form();

    expect(props.levels).toEqual(["building", "admin_only"]);
    expect(props.units).toEqual([]);
  });

  it("sends away everyone who cannot post", async () => {
    const w = await buildingWithEveryLevel();

    await w.signInAs.anonymous();
    await expect(newPostPage()).rejects.toMatchObject(redirectTo("/"));
    await w.signInAs.mgmtRep();
    await expect(newPostPage()).rejects.toMatchObject(redirectTo("/dashboard"));
    await w.signInAs.systemAdminOutside();
    await expect(newPostPage()).rejects.toMatchObject(redirectTo("/admin/system"));
  });

  it("reads nothing of the building for a management rep before sending it away", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.mgmtRep();

    const read = await rowsReadBy(() => newPostPage().catch(() => null));

    expect(read).not.toContain(w.named.id);
    expect(read).not.toContain(w.section.id);
  });

  it("opens a draft for the unit that wrote it, with its text, section and photos", async () => {
    const w = await buildingWithEveryLevel();
    await prisma.image.create({ data: { postId: w.posts.draft.id, url: "https://example.test/photo.jpg" } });
    await w.signInAs.author();

    const props = await form({ draft: w.posts.draft.id });

    expect(props.draft).toEqual({
      id: w.posts.draft.id,
      title: TITLES.draft,
      content: `Body of: ${TITLES.draft}`,
      sectionId: w.section.id,
      imageUrls: ["https://example.test/photo.jpg"],
    });
  });

  it.each(SIGNED_IN.filter(({ viewer }) => !["author", "mgmtRep", "systemAdminOutside"].includes(viewer)))("does not open a draft for $who", async ({ viewer }) => {
    const w = await buildingWithEveryLevel();
    await w.signInAs[viewer]();

    await expect(newPostPage({ draft: w.posts.draft.id })).rejects.toMatchObject(NOT_FOUND);
    expect(await rowsReadBy(() => newPostPage({ draft: w.posts.draft.id }).catch(() => null))).not.toContain(TITLES.draft);
  });

  it("does not open a post that is no longer a draft, even for its author", async () => {
    const w = await buildingWithEveryLevel();
    await w.signInAs.author();

    for (const level of ["building", "admin_only", "units"] as const) {
      await expect(newPostPage({ draft: w.posts[level].id })).rejects.toMatchObject(NOT_FOUND);
    }
    await expect(newPostPage({ draft: "no-such-post" })).rejects.toMatchObject(NOT_FOUND);
  });
});
