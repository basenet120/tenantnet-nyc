import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { POST as addSection, PUT as updateSection } from "@/app/api/admin/sections/route";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import { GET as listSections } from "@/app/api/sections/route";
import NewPostPage from "@/app/new-post/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { appStrings } from "@/i18n/strings";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canViewPost } from "@/lib/post-filters";
import { postColumns, type PostInput } from "@/lib/post-input";
import { cheapPasswordHashing } from "./helpers/accounts";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { elementsNamed, NOT_FOUND, pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Phase B11: a section can be a mutual-aid section, where neighbours offer and ask for
// help. Its posts never get a status, it is always tenant-only and never issue-tracking,
// and only the tenant side makes a section one. (Who is shown a tenant-only section is
// tests/b6-tenant-only.test.ts; these tests are about what the mutual-aid kind adds.)

cheapPasswordHashing();

const OFFER_TITLE = "Spare air conditioner, free";
const REQUEST_TITLE = "Babysitter for Thursday";

/** One building with an issue-tracking section, an ordinary one and a mutual-aid one, and everyone who might ask. */
async function scene() {
  const building = await createBuilding();
  const issues = await createSection(building.id, { slug: "issues", name: "Repairs", hasIssueTracking: true, sortOrder: 1 });
  const plain = await createSection(building.id, { slug: "community", name: "Community", sortOrder: 2 });
  const aid = await createSection(building.id, { slug: "mutual-aid", name: "Neighbors helping", mutualAid: true, tenantOnly: true, sortOrder: 3 });
  const unit = await createUnit(building.id, { label: "1A" });
  const neighbor = await createUnit(building.id, { label: "2B" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);
  const offer = await createPost(aid, { unitId: unit.id, title: OFFER_TITLE });
  const request = await createPost(aid, { unitId: neighbor.id, title: REQUEST_TITLE });
  const leak = await createPost(issues, { unitId: unit.id, title: "Leak under the sink", status: "reported" });
  const signInAs = {
    unit: () => signInAsUnit(unit),
    neighbor: () => signInAsUnit(neighbor),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdminInside: () => signInAsAdmin(systemAdmin, building.id),
  };
  return { building, issues, plain, aid, unit, neighbor, tenantRep, mgmtRep, systemAdmin, offer, request, leak, signInAs };
}

type Scene = Awaited<ReturnType<typeof scene>>;
type Viewer = keyof Scene["signInAs"];

const TENANT_SIDE: { viewer: Viewer; who: string }[] = [
  { viewer: "unit", who: "a unit" },
  { viewer: "tenantRep", who: "the tenant rep" },
  { viewer: "systemAdminInside", who: "a system admin who has entered the building" },
];

const putSection = (body: unknown) => updateSection(apiRequest("/api/admin/sections", { method: "PUT", body }));
const postSection = (body: unknown) => addSection(apiRequest("/api/admin/sections", { body }));
const sectionPage = (slug: string, status?: string) =>
  SectionFeedPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve(status ? { status } : {}) });
const kindOf = (id: string) =>
  prisma.section.findUniqueOrThrow({ where: { id }, select: { mutualAid: true, tenantOnly: true, hasIssueTracking: true } });

/** Makes the request and says what it answered and which rows it changed. */
async function attempt(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { status: response.status, changes: rowsChanged(before, await everyRow()) };
}

describe("the database", () => {
  it.each([
    ["issue-tracking", { mutualAid: true, tenantOnly: true, hasIssueTracking: true }],
    ["open to the management rep", { mutualAid: true, tenantOnly: false }],
  ])("refuses a mutual-aid section that is %s", async (_case, kind) => {
    const building = await createBuilding();

    await expect(createSection(building.id, kind)).rejects.toThrow(/sections_mutual_aid_kind/);
    expect(await prisma.section.count()).toBe(0);
  });

  it("refuses to open a mutual-aid section to the management rep, or to track issues in it", async () => {
    const w = await scene();

    await expect(prisma.section.update({ where: { id: w.aid.id }, data: { tenantOnly: false } })).rejects.toThrow(/sections_mutual_aid_kind/);
    await expect(prisma.section.update({ where: { id: w.aid.id }, data: { hasIssueTracking: true } })).rejects.toThrow(/sections_mutual_aid_kind/);
  });
});

describe("POST /api/admin/sections", () => {
  it.each([
    { who: "the tenant rep", viewer: "tenantRep" as const, role: "tenant_rep", actor: (w: Scene) => w.tenantRep.id },
    { who: "a system admin who has entered the building", viewer: "systemAdminInside" as const, role: "system_admin", actor: (w: Scene) => w.systemAdmin.id },
  ])("makes a mutual-aid section for $who: tenant-only, without issue tracking, and recorded", async ({ viewer, role, actor }) => {
    const w = await scene();
    await w.signInAs[viewer]();

    const response = await postSection({ name: "Skill swap", slug: "skill-swap", mutualAid: true });

    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await kindOf(id)).toEqual({ mutualAid: true, tenantOnly: true, hasIssueTracking: false });
    const by = { buildingId: w.building.id, actorRole: role, actorId: actor(w), subjectId: id, details: { section: "Skill swap" } };
    expect(await auditEntries()).toEqual([
      auditEntry({ ...by, kind: "section_created" }),
      auditEntry({ ...by, kind: "section_closed_to_management" }),
      auditEntry({ ...by, kind: "section_made_mutual_aid" }),
    ]);
  });

  it("makes an ordinary section when mutual aid is not asked for", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    const response = await postSection({ name: "Parking", slug: "parking" });

    expect(response.status).toBe(201);
    expect(await kindOf((await response.json()).id)).toEqual({ mutualAid: false, tenantOnly: false, hasIssueTracking: false });
    expect((await auditEntries()).map((entry) => entry.kind)).toEqual(["section_created"]);
  });

  it.each([
    ["mutual aid as text", { mutualAid: "true" }, 400],
    ["mutual aid as a number", { mutualAid: 1 }, 400],
    ["mutual aid together with issue tracking", { mutualAid: true, hasIssueTracking: true }, 400],
    ["mutual aid that is open to the management rep", { mutualAid: true, tenantOnly: false }, 400],
  ])("refuses %s and creates nothing", async (_case, kind, status) => {
    const w = await scene();
    await w.signInAs.tenantRep();

    expect(await attempt(() => postSection({ name: "Skill swap", slug: "skill-swap", ...kind }))).toEqual({ status, changes: [] });
  });

  it.each([
    ["a management rep", "mgmtRep" as const, 403],
    ["a unit", "unit" as const, 401],
  ])("is closed to %s", async (_who, viewer, status) => {
    const w = await scene();
    await w.signInAs[viewer]();

    expect(await attempt(() => postSection({ name: "Skill swap", slug: "skill-swap", mutualAid: true }))).toEqual({ status, changes: [] });
  });
});

describe("PUT /api/admin/sections", () => {
  it("makes an ordinary section a mutual-aid one, closes it to the management rep, and records both", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    const response = await putSection({ id: w.plain.id, mutualAid: true });

    expect(response.status).toBe(200);
    expect(await kindOf(w.plain.id)).toEqual({ mutualAid: true, tenantOnly: true, hasIssueTracking: false });
    const by = { buildingId: w.building.id, actorRole: "tenant_rep", actorId: w.tenantRep.id, subjectId: w.plain.id, details: { section: "Community" } };
    expect(await auditEntries()).toEqual([
      auditEntry({ ...by, kind: "section_closed_to_management" }),
      auditEntry({ ...by, kind: "section_made_mutual_aid" }),
    ]);
  });

  it("records only the new kind for a section that was tenant-only already", async () => {
    const w = await scene();
    await prisma.section.update({ where: { id: w.plain.id }, data: { tenantOnly: true } });
    await w.signInAs.tenantRep();

    expect((await putSection({ id: w.plain.id, mutualAid: true })).status).toBe(200);

    expect((await auditEntries()).map((entry) => entry.kind)).toEqual(["section_made_mutual_aid"]);
  });

  it("takes issue tracking off and mutual aid on in one request, when both are asked for", async () => {
    const w = await scene();
    await prisma.post.deleteMany({ where: { sectionId: w.issues.id } });
    await w.signInAs.tenantRep();

    expect((await putSection({ id: w.issues.id, mutualAid: true, hasIssueTracking: false })).status).toBe(200);

    expect(await kindOf(w.issues.id)).toEqual({ mutualAid: true, tenantOnly: true, hasIssueTracking: false });
    expect((await auditEntries()).map((entry) => entry.kind)).toEqual(["section_updated", "section_closed_to_management", "section_made_mutual_aid"]);
  });

  it("makes a mutual-aid section an ordinary one again, which stays tenant-only", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    expect((await putSection({ id: w.aid.id, mutualAid: false })).status).toBe(200);

    expect(await kindOf(w.aid.id)).toEqual({ mutualAid: false, tenantOnly: true, hasIssueTracking: false });
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "section_mutual_aid_ended", buildingId: w.building.id, actorRole: "tenant_rep", actorId: w.tenantRep.id, subjectId: w.aid.id, details: { section: "Neighbors helping" } }),
    ]);
  });

  it("records nothing for a mutual-aid section saved as it was", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    expect((await putSection({ id: w.aid.id, mutualAid: true, tenantOnly: true, hasIssueTracking: false })).status).toBe(200);

    expect(await auditEntries()).toEqual([]);
  });

  type Refusal = { refusal: string; body: (w: Scene) => Record<string, unknown>; status: number; as?: Viewer };
  const REFUSALS: Refusal[] = [
    { refusal: "mutual aid for a section that tracks issues", body: (w) => ({ id: w.issues.id, mutualAid: true }), status: 409 },
    { refusal: "mutual aid and issue tracking in one request", body: (w) => ({ id: w.plain.id, mutualAid: true, hasIssueTracking: true }), status: 400 },
    { refusal: "mutual aid that stays open to the management rep", body: (w) => ({ id: w.plain.id, mutualAid: true, tenantOnly: false }), status: 400 },
    { refusal: "mutual aid as text", body: (w) => ({ id: w.plain.id, mutualAid: "yes" }), status: 400 },
    { refusal: "issue tracking in a mutual-aid section", body: (w) => ({ id: w.aid.id, hasIssueTracking: true }), status: 409 },
    { refusal: "opening a mutual-aid section to the management rep", body: (w) => ({ id: w.aid.id, tenantOnly: false }), status: 409 },
    { refusal: "a management rep", body: (w) => ({ id: w.plain.id, mutualAid: true }), status: 403, as: "mgmtRep" },
    { refusal: "a unit", body: (w) => ({ id: w.plain.id, mutualAid: true }), status: 401, as: "unit" },
  ];

  it.each(REFUSALS)("refuses $refusal and changes nothing", async ({ body, status, as = "tenantRep" }) => {
    const w = await scene();
    await w.signInAs[as]();

    expect(await attempt(() => putSection(body(w)))).toEqual({ status, changes: [] });
  });

  it("refuses mutual aid for a section that holds a post with a status, tracked or not", async () => {
    const w = await scene();
    // Issue tracking was switched off, and the status of what was posted before stayed.
    await createPost(w.plain, { unitId: w.unit.id, status: "acknowledged" });
    await w.signInAs.tenantRep();

    expect(await attempt(() => putSection({ id: w.plain.id, mutualAid: true }))).toEqual({ status: 409, changes: [] });
  });

  describe("when the entry cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);

    it("neither makes nor ends a mutual-aid section", async () => {
      const w = await scene();
      await w.signInAs.tenantRep();
      const before = await everyRow();

      await expect(putSection({ id: w.plain.id, mutualAid: true })).rejects.toThrow();
      await expect(putSection({ id: w.aid.id, mutualAid: false })).rejects.toThrow();
      await expect(postSection({ name: "Skill swap", slug: "skill-swap", mutualAid: true })).rejects.toThrow();

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });
});

describe("a post in a mutual-aid section", () => {
  const write = (sectionId: string, more: Record<string, unknown> = {}) =>
    createPostRoute(apiRequest("/api/posts", { body: { title: "Free moving boxes", content: "In the lobby until Sunday.", sectionId, ...more } }));
  const statusOf = async (response: Response) =>
    (await prisma.post.findUniqueOrThrow({ where: { id: (await response.json()).id }, select: { status: true } })).status;

  it("gets no status, where the same post in an issue-tracking section is reported", async () => {
    const w = await scene();
    await w.signInAs.unit();

    expect(await statusOf(await write(w.aid.id))).toBeNull();
    expect(await statusOf(await write(w.issues.id))).toBe("reported");
  });

  it("gets no status from postColumns() even for a section stored as both kinds", async () => {
    const w = await scene();
    await w.signInAs.unit();
    const session = await getSession();
    const input: PostInput = {
      title: "Free moving boxes",
      content: "In the lobby until Sunday.",
      language: "en",
      section: { id: w.aid.id, hasIssueTracking: true, mutualAid: true },
      visibility: "building",
      recipientUnitIds: [],
      imageUrls: [],
    };

    expect((await postColumns(session!, input)).status).toBeNull();
    expect((await postColumns(session!, { ...input, section: { ...input.section, mutualAid: false } })).status).toBe("reported");
  });

  // The two routes that set a status are not this phase's files: they set whatever status
  // they are sent, in any section. The moderation pages offer no status where a section
  // does not track issues, so this is reached only by a request written by hand. The change
  // is under "Needs from the lead" in the pull request; remove `.fails` when it is applied.
  it.fails("is not given a status by an admin either", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();
    const at = { params: Promise.resolve({ id: w.offer.id }) };

    const direct = await updatePost(apiRequest(`/api/admin/posts/${w.offer.id}`, { method: "PATCH", body: { status: "acknowledged" } }), at);
    const moderated = await moderatePost(apiRequest(`/api/admin/posts/${w.offer.id}/moderate`, { method: "PATCH", body: { action: "status", value: "fixed" } }), at);

    expect([direct.status, moderated.status]).toEqual([409, 409]);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: w.offer.id } })).status).toBeNull();
    expect(await auditEntries()).toEqual([]);
  });

  it("keeps the four levels: the tenant rep only, chosen units, and a draft", async () => {
    const w = await scene();
    await w.signInAs.unit();
    const idOf = async (response: Response) => (await response.json()).id as string;
    const neighbor = { type: "unit", unitId: w.neighbor.id, buildingId: w.building.id } as const;
    const rep = { type: "admin", role: "tenant_rep", buildingId: w.building.id } as const;
    const mgmt = { type: "admin", role: "mgmt_rep", buildingId: w.building.id } as const;

    const building = await idOf(await write(w.aid.id));
    const repOnly = await idOf(await write(w.aid.id, { visibility: "admin_only" }));
    const chosen = await idOf(await write(w.aid.id, { visibility: "units", recipientUnitIds: [w.neighbor.id] }));
    const draft = await idOf(await write(w.aid.id, { visibility: "draft" }));

    const seenBy = async (viewer: Parameters<typeof canViewPost>[0]) =>
      Promise.all([building, repOnly, chosen, draft].map((id) => canViewPost(viewer, id)));
    expect(await seenBy(neighbor)).toEqual([true, false, true, false]);
    expect(await seenBy(rep)).toEqual([true, true, false, false]);
    expect(await seenBy(mgmt)).toEqual([false, false, false, false]);
  });
});

describe.each(TENANT_SIDE)("a mutual-aid section, for $who", ({ viewer }) => {
  it("lists its posts as mutual aid, without a status and without the status filter", async () => {
    const w = await scene();
    // A status that got onto a post some other way is not shown here either.
    await prisma.post.update({ where: { id: w.offer.id }, data: { status: "reported" } });
    await w.signInAs[viewer]();

    const page = await sectionPage("mutual-aid");
    const cards = elementsNamed(page, "PostCard");
    const text = pageText(page);

    expect(cards.map((card) => card.title).sort()).toEqual([REQUEST_TITLE, OFFER_TITLE].sort());
    expect(cards.map((card) => [card.mutualAid, card.status])).toEqual([[true, null], [true, null]]);
    expect(text).toContain(appStrings.mutual_aid_intro);
    expect(text).not.toContain("?status=");
  });

  it("lists every post whatever status the address asks for", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    expect(elementsNamed(await sectionPage("mutual-aid", "reported"), "PostCard")).toHaveLength(2);
  });

  it("leads to the skills directory and to the list of local resources", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    const text = pageText(await sectionPage("mutual-aid"));

    expect(text).toContain("/mutual-aid/skills");
    expect(text).toContain("/mutual-aid/resources");
  });

  it("is told apart from the other sections by GET /api/sections and by the page a post is written on", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    const listed: { slug: string; mutualAid: boolean }[] = await (await listSections()).json();
    const form = elementsNamed(await NewPostPage({ searchParams: Promise.resolve({}) }), "NewPostForm")[0];

    expect(listed.map(({ slug, mutualAid }) => ({ slug, mutualAid }))).toEqual([
      { slug: "issues", mutualAid: false },
      { slug: "community", mutualAid: false },
      { slug: "mutual-aid", mutualAid: true },
    ]);
    expect((form.sections as { id: string; mutualAid: boolean }[]).map(({ id, mutualAid }) => ({ id, mutualAid }))).toEqual([
      { id: w.issues.id, mutualAid: false },
      { id: w.plain.id, mutualAid: false },
      { id: w.aid.id, mutualAid: true },
    ]);
  });
});

describe("an ordinary section", () => {
  it("carries no mark of mutual aid and keeps its status filter", async () => {
    const w = await scene();
    await w.signInAs.unit();

    const page = await sectionPage("issues");
    const text = pageText(page);

    expect(elementsNamed(page, "PostCard").map((card) => [card.mutualAid, card.status])).toEqual([[false, "reported"]]);
    expect(text).toContain("?status=reported");
    expect(text).not.toContain(appStrings.mutual_aid_intro);
    expect(text).not.toContain("/mutual-aid/skills");
  });
});

describe("a mutual-aid section, for a management rep", () => {
  it("is not there: not its page, not in the list of sections, and not where a post is written", async () => {
    const w = await scene();
    await w.signInAs.mgmtRep();

    await expect(sectionPage("mutual-aid")).rejects.toMatchObject(NOT_FOUND);
    const listed: { slug: string; mutualAid: boolean }[] = await (await listSections()).json();
    expect(listed.map(({ slug, mutualAid }) => ({ slug, mutualAid }))).toEqual([
      { slug: "issues", mutualAid: false },
      { slug: "community", mutualAid: false },
    ]);
    // The pages it does read lead nowhere near the directory or the list.
    const text = pageText(await sectionPage("community"));
    expect(text).not.toContain("/mutual-aid/");
  });

  it("stays out of reach of a section made mutual aid through the route, and of every post in it", async () => {
    const w = await scene();
    const post = await createPost(w.plain, { unitId: w.unit.id, title: "Potluck in the hallway" });
    const mgmt = { type: "admin", role: "mgmt_rep", buildingId: w.building.id } as const;
    expect(await canViewPost(mgmt, post.id)).toBe(true);
    await w.signInAs.tenantRep();

    expect((await putSection({ id: w.plain.id, mutualAid: true })).status).toBe(200);

    expect(await canViewPost(mgmt, post.id)).toBe(false);
    await w.signInAs.mgmtRep();
    await expect(sectionPage("community")).rejects.toMatchObject(NOT_FOUND);
  });
});

describe("a new building", () => {
  it("starts with a mutual-aid section when a system admin onboards it", async () => {
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(
      apiRequest("/api/admin/system/onboard", {
        body: { address: "7 Seventh Street", borough: "manhattan", zip: "10027", floors: 2, totalUnits: 4, tenantRepEmail: "rep-seven@example.test", tenantRepPassword: "a-test-password" },
      }),
    );

    expect(response.status).toBe(200);
    const { buildingId } = await response.json();
    const sections = await prisma.section.findMany({ where: { buildingId }, orderBy: { sortOrder: "asc" } });
    expect(sections.map((section) => section.slug)).toEqual(["maintenance", "landlord-issues", "bulletins", "community", "safety", "mutual-aid"]);
    expect(sections.filter((section) => section.mutualAid).map(({ slug, tenantOnly, hasIssueTracking }) => ({ slug, tenantOnly, hasIssueTracking }))).toEqual([
      { slug: "mutual-aid", tenantOnly: true, hasIssueTracking: false },
    ]);
  });

  const seed = () =>
    spawnSync("node_modules/.bin/tsx", ["prisma/seed.ts"], {
      env: { ...process.env, ADMIN_EMAIL: "admin@example.test", ADMIN_PASSWORD: "a-seeded-password" },
      encoding: "utf8",
    });
  const mutualAidSections = () => prisma.section.findMany({ where: { mutualAid: true }, select: { slug: true, tenantOnly: true, hasIssueTracking: true } });

  it("starts with one when the seed creates it, and a building that exists is not given one", async () => {
    const first = seed();

    expect(first.status, first.stderr).toBe(0);
    expect(await mutualAidSections()).toEqual([{ slug: "mutual-aid", tenantOnly: true, hasIssueTracking: false }]);

    // The building is there now: a tenant rep who removed the section does not get it back.
    await prisma.section.deleteMany({ where: { mutualAid: true } });
    const again = seed();

    expect(again.status, again.stderr).toBe(0);
    expect(await mutualAidSections()).toEqual([]);
    expect(await prisma.section.count()).toBe(5);
  });
});
