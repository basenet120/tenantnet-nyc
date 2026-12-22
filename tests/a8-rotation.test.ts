import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { PATCH as threadRoute } from "@/app/api/admin/reports/[id]/thread/route";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { POST as voteRoute } from "@/app/api/governance/motions/[id]/vote/route";
import { POST as addComment } from "@/app/api/comments/route";
import { DELETE as deleteDraft, PUT as saveDraft } from "@/app/api/posts/[id]/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import { POST as registerRoute } from "@/app/api/register/route";
import { PATCH as markRoute } from "@/app/api/reports/[id]/route";
import { POST as translate } from "@/app/api/translate/route";
import { GET as download } from "@/app/api/vault/[id]/route";
import { POST as authorizeUpload } from "@/app/api/vault/uploads/route";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import MotionPage from "@/app/governance/motions/[id]/page";
import OfficesPage from "@/app/governance/offices/page";
import NewPostPage from "@/app/new-post/page";
import PostPage from "@/app/post/[id]/page";
import ReportPage from "@/app/reports/[id]/page";
import ReportsPage from "@/app/reports/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import VaultPage from "@/app/vault/page";
import type { PostVisibility } from "@/generated/prisma/client";
import { appStrings } from "@/i18n/strings";
import { auditWording, readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canViewPost, postVisibilityWhere, type PostViewer } from "@/lib/post-filters";
import { listReports, readReport, reportVisibilityWhere, type ReportViewer } from "@/lib/reports";
import { keptVaultWhere, vaultViewer, vaultWhere } from "@/lib/vault";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { acceptAuditEntries, auditEntries, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { createCommittee, createOffice, createOpenMotion, setMode } from "./helpers/governance";
import { PASSWORD, browserOfAdmin, browserOfUnit, countMessages, pageOfUnit, reads, refusalOf } from "./helpers/messages";
import { elementsNamed, NOT_FOUND, pageText, rowsReadBy } from "./helpers/page";
import { createReport } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { VAULT_TOKEN, createVaultDocument, fakeVaultStore, vaultRows, type FakeVaultStore } from "./helpers/vault";

// Rotating a unit's door code ends a household's account. What that account alone could
// read does not pass to whoever registers the unit next: its posts for the tenant rep only,
// its posts to chosen units, its drafts, the posts other units shared with it, the reports
// it sent, the details of audit log entries restricted to "the unit concerned", and its
// vault documents. What other people could read stays exactly as it was for them.
//
// The rules are where they were: postVisibilityWhere(), reportVisibilityWhere(),
// readAuditLog() and vaultWhere(). A unit as a viewer carries `since`, the moment its
// present door code was issued (units.qr_token_created_at), and each rule shows a unit what
// only its account may read from that moment on. This file asks every kind of viewer,
// before a rotation and after one, on every page and route that reads those things. Who is
// emailed is in a8-rotation-notifications.test.ts.

cheapPasswordHashing();

// Nothing is sent to Vercel Blob: the client is replaced, and answers from `store`.
const blob = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return { get: vi.fn(), head: vi.fn(), del: vi.fn(), clientToken: vi.fn(), BlobNotFoundError };
});
vi.mock("@vercel/blob", () => ({ get: blob.get, head: blob.head, del: blob.del, BlobNotFoundError: blob.BlobNotFoundError }));
vi.mock("@vercel/blob/client", () => ({ generateClientTokenFromReadWriteToken: blob.clientToken }));

let store: FakeVaultStore;

beforeEach(() => {
  vi.stubEnv("VAULT_READ_WRITE_TOKEN", VAULT_TOKEN);
  store = fakeVaultStore(blob);
});

afterEach(() => {
  vi.useRealTimers();
});

const LEVELS = ["building", "admin_only", "units", "draft"] as const satisfies readonly PostVisibility[];

// The four posts unit 3A wrote, one at each level, and the post unit 2B shared with it.
const THINGS = [...LEVELS, "shared"] as const;
type Thing = (typeof THINGS)[number];

const TITLES: Record<Thing, string> = {
  building: "Hallway light is out",
  admin_only: "Rent strike meeting",
  units: "Noise through our shared wall",
  draft: "Not ready to post yet",
  shared: "Could you water my plants",
};

const REPORT = "No heat in 3A since Monday";
const REPORT_TEXT = "It is 52 degrees in the bedroom.";
const LANDLORD = "landlord@example.test";
const LEASE = "Lease of the household in 3A";
const MINUTES = "Minutes of the tenants meeting";

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const postPage = (id: string) => PostPage(withId(id));
const sectionPage = () => SectionFeedPage({ params: Promise.resolve({ slug: "issues" }), searchParams: Promise.resolve({}) });
const reportPage = (id: string) => ReportPage(withId(id));
const logPage = () => AuditLogPage({ searchParams: Promise.resolve({}) });
const commentOn = (postId: string) => addComment(apiRequest("/api/comments", { body: { postId, content: "Thanks for flagging this." } }));
const translation = (sourceType: string, sourceId: string) => translate(apiRequest("/api/translate", { body: { toLang: "es", sourceType, sourceId } }));
const moderate = (id: string, body: unknown) => moderatePost(apiRequest("/api/admin/posts/x/moderate", { method: "PATCH", body }), withId(id));
const mark = (id: string, status: string) => markRoute(apiRequest("/api/reports/x", { method: "PATCH", body: { status } }), withId(id));
const thread = (id: string, body: unknown) => threadRoute(apiRequest("/api/admin/reports/x/thread", { method: "PATCH", body }), withId(id));
const rotate = (id: string) => rotateQrCode(apiRequest("/api/admin/units/x/rotate", { method: "POST" }), withId(id));
const fetchFile = (id: string) => download(apiRequest(`/api/vault/${id}`), withId(id));
const titlesIn = (text: string) => THINGS.filter((thing) => text.includes(TITLES[thing]));

/** Does the request and says which rows it added, removed or changed, in any table. */
async function changesBy(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { response, changes: rowsChanged(before, await everyRow()) };
}

/**
 * Someone scans the unit's door code and registers, through the routes a tenant uses. The
 * unit is signed in afterwards, as it is in a browser.
 */
async function moveIn(unit: { id: string; buildingId: string }, username: string) {
  await signInAsUnit(unit);
  const response = await registerRoute(
    apiRequest("/api/register", { body: { firstName: "Newcomer", email: `${username}@example.test`, username, password: "a-new-household" } }),
  );
  expect(response.status).toBe(200);
}

/**
 * One building. Unit 3A wrote a post at each level (the one to chosen units names 2B), was
 * named on a post by 2B, sent a report and keeps a document in its vault. The tenant rep
 * has acted on its post for the tenant rep only and on its report, so the log holds two
 * entries whose details are restricted to "the unit concerned". Unit 5D is named on 2B's
 * post too, and nobody has registered it yet.
 */
async function household() {
  const building = await createBuilding({ name: "Home House" });
  const section = await createSection(building.id, { slug: "issues", name: "Maintenance", hasIssueTracking: true });
  const unit = await createUnit(building.id, { label: "3A", firstName: "Adalheid", email: "adalheid@example.test", username: "adalheid_3a" });
  const friend = await createUnit(building.id, { label: "2B" });
  const other = await createUnit(building.id, { label: "4C" });
  const empty = await createUnit(building.id, { label: "5D", isRegistered: false });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);

  const posts = {} as Record<Thing, Awaited<ReturnType<typeof createPost>>>;
  const comments = {} as Record<Thing, Awaited<ReturnType<typeof createComment>>>;
  for (const level of LEVELS) {
    posts[level] = await createPost(section, {
      unitId: unit.id,
      title: TITLES[level],
      body: `Body of: ${TITLES[level]}`,
      visibility: level,
      status: level === "building" || level === "admin_only" ? "reported" : null,
      ...(level === "units" && { recipients: { create: [{ unitId: friend.id }] } }),
    });
    comments[level] = await createComment(posts[level].id, { unitId: unit.id, body: `Comment on: ${TITLES[level]}` });
  }
  posts.shared = await createPost(section, {
    unitId: friend.id,
    title: TITLES.shared,
    body: `Body of: ${TITLES.shared}`,
    visibility: "units",
    recipients: { create: [{ unitId: unit.id }, { unitId: empty.id }] },
  });
  comments.shared = await createComment(posts.shared.id, { unitId: friend.id, body: `Comment on: ${TITLES.shared}` });

  const report = await createReport(building.id, { unitId: unit.id, subject: REPORT, message: REPORT_TEXT, recipient: LANDLORD });
  const documents = {
    own: await createVaultDocument(store, { unit }, { title: LEASE }),
    tenants: await createVaultDocument(store, { buildingId: building.id, audience: "tenants" }, { title: MINUTES }),
  };

  // What the tenant rep did with them is in the log, restricted to the unit concerned.
  await signInAsAdmin(tenantRep);
  expect((await moderate(posts.admin_only.id, { action: "status", value: "acknowledged" })).status).toBe(200);
  expect((await mark(report.id, "replied")).status).toBe(200);
  signOut();

  const signInAs = {
    unit: () => signInAsUnit(unit),
    friend: () => signInAsUnit(friend),
    other: () => signInAsUnit(other),
    // Registers 5D, which stays signed in: the post that names it was written before anyone had.
    late: () => moveIn(empty, "late_5d"),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdmin: () => signInAsAdmin(systemAdmin, building.id),
  };
  return { building, section, unit, friend, other, empty, tenantRep, mgmtRep, systemAdmin, posts, comments, report, documents, signInAs };
}

type World = Awaited<ReturnType<typeof household>>;
type Viewer = keyof World["signInAs"];

/** The tenant rep rotates 3A's door code, through the route. */
async function rotateDoorCode(h: World) {
  await h.signInAs.tenantRep();
  const response = await rotate(h.unit.id);
  expect(response.status).toBe(200);
  signOut();
  return response;
}

/** The same building after 3A's door code was rotated and someone has registered the unit again. */
async function afterRotation() {
  const h = await household();
  await rotateDoorCode(h);
  await moveIn(h.unit, "next_3a");
  signOut();
  return h;
}

const STAGES = {
  before: { world: household, when: "before its door code is rotated" },
  after: { world: afterRotation, when: "after its door code was rotated and the unit registered again" },
} as const;

// THE table of this file: which of the five posts each viewer may open, before the rotation
// and after it. Only the first line changes. The draft is deleted by the rotation.
const READERS: { viewer: Viewer; who: string; before: readonly Thing[]; after: readonly Thing[] }[] = [
  { viewer: "unit", who: "unit 3A itself", before: ["building", "admin_only", "units", "draft", "shared"], after: ["building"] },
  { viewer: "friend", who: "the unit it shared a post with, and that shared one with it", before: ["building", "units", "shared"], after: ["building", "units", "shared"] },
  { viewer: "late", who: "a unit that registered after a post named it", before: ["building", "shared"], after: ["building", "shared"] },
  { viewer: "other", who: "another unit of the building", before: ["building"], after: ["building"] },
  { viewer: "tenantRep", who: "the tenant rep", before: ["building", "admin_only"], after: ["building", "admin_only"] },
  { viewer: "systemAdmin", who: "a system admin who has entered the building", before: ["building", "admin_only"], after: ["building", "admin_only"] },
  { viewer: "mgmtRep", who: "a management rep", before: ["building"], after: ["building"] },
];

const CASES = READERS.flatMap((reader) =>
  (["before", "after"] as const).map((stage) => ({ viewer: reader.viewer, who: reader.who, stage, when: STAGES[stage].when, sees: reader[stage] })),
);

describe.each(CASES)("the posts of unit 3A and the post shared with it, for $who, $when", ({ viewer, stage, sees }) => {
  it("are given by the rule to exactly those who may open them", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();
    const session = (await getSession())!;

    const visible = await prisma.post.findMany({ where: postVisibilityWhere(session), select: { title: true } });

    expect(titlesIn(visible.map((post) => post.title).join("\n"))).toEqual(sees);
    expect(visible).toHaveLength(sees.length);
    for (const thing of THINGS) {
      expect([thing, await canViewPost(session, h.posts[thing].id)]).toEqual([thing, sees.includes(thing)]);
    }
  });

  it("each have a page for those readers, and none for anyone else", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();

    for (const thing of THINGS) {
      const page = postPage(h.posts[thing].id);
      if (sees.includes(thing)) expect(pageText(await page)).toContain(TITLES[thing]);
      else await expect(page, thing).rejects.toMatchObject(NOT_FOUND);
    }
  });

  it("are listed on the dashboard and the section page for those readers, and not read for anyone else", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();

    expect(titlesIn(pageText(await DashboardPage()))).toEqual(sees);
    expect(titlesIn(pageText(await sectionPage()))).toEqual(sees);
    // Nothing more reached the server's memory than was shown.
    expect(titlesIn(await rowsReadBy(() => DashboardPage()))).toEqual(sees);
    expect(titlesIn(await rowsReadBy(() => sectionPage()))).toEqual(sees);
  });

  it("take a comment from those readers only", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();

    for (const thing of THINGS) {
      const { response, changes } = await changesBy(() => commentOn(h.posts[thing].id));

      // A draft takes no comment, even from the unit that wrote it.
      const expected = !sees.includes(thing) ? 404 : thing === "draft" ? 409 : 200;
      expect([thing, response.status]).toEqual([thing, expected]);
      expect(changes.map(({ table }) => table)).toEqual(expected === 200 ? ["comments"] : []);
      expect(await response.text()).not.toContain(TITLES[thing]);
    }
  });

  it("are translated, title, text and comment, for those readers only", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();

    for (const thing of THINGS) {
      const responses = [
        await translation("post_title", h.posts[thing].id),
        await translation("post_body", h.posts[thing].id),
        await translation("comment_body", h.comments[thing].id),
      ];

      const expected = sees.includes(thing) ? 200 : 404;
      expect([thing, ...responses.map((response) => response.status)]).toEqual([thing, expected, expected, expected]);
      const text = (await Promise.all(responses.map((response) => response.text()))).join("\n");
      if (expected === 200) expect(text).toContain(TITLES[thing]);
      else expect(text).not.toContain(TITLES[thing]);
    }
  });
});

describe("the household that registers a unit after its door code was rotated", () => {
  it("is not shown the last household's draft by the page a post is written on, and cannot change or delete it", async () => {
    const h = await household();
    // The rule alone, without the deletion: the draft of an account that has ended.
    await prisma.unit.update({ where: { id: h.unit.id }, data: { qrTokenCreatedAt: new Date(Date.now() + 1000) } });
    await h.signInAs.unit();
    const draft = h.posts.draft.id;

    await expect(NewPostPage({ searchParams: Promise.resolve({ draft }) })).rejects.toMatchObject(NOT_FOUND);
    const saved = await changesBy(() =>
      saveDraft(apiRequest(`/api/posts/${draft}`, { method: "PUT", body: { title: "Mine now", content: "Changed.", sectionId: h.section.id, visibility: "building" } }), withId(draft)),
    );
    const deleted = await changesBy(() => deleteDraft(apiRequest(`/api/posts/${draft}`, { method: "DELETE" }), withId(draft)));

    expect([saved.response.status, deleted.response.status]).toEqual([404, 404]);
    expect([...saved.changes, ...deleted.changes]).toEqual([]);
  });

  it("is shown as its open issues the unit's issues that the whole building reads, and no other", async () => {
    const h = await afterRotation();
    await h.signInAs.unit();

    const cards = elementsNamed(await DashboardPage(), "PostCard").map((card) => card.title);

    // Listed twice: under "Your Open Issues" and under "Recent Posts".
    expect(cards.filter((title) => title === TITLES.building)).toHaveLength(2);
    expect(cards).not.toContain(TITLES.admin_only);
  });

  it("sees what it writes itself at every level, and what is shared with it from now on", async () => {
    const h = await afterRotation();
    await h.signInAs.unit();
    const create = (body: object) => createPostRoute(apiRequest("/api/posts", { body: { content: "Written by the new household.", sectionId: h.section.id, ...body } }));
    const own = {
      building: await create({ title: "New: for the building", visibility: "building" }),
      admin_only: await create({ title: "New: for the tenant rep", visibility: "admin_only" }),
      units: await create({ title: "New: for 2B", visibility: "units", recipientUnitIds: [h.friend.id] }),
      draft: await create({ title: "New: a draft", visibility: "draft" }),
    };
    expect(Object.values(own).map((response) => response.status)).toEqual([200, 200, 200, 200]);
    await h.signInAs.friend();
    const forIt = await createPostRoute(
      apiRequest("/api/posts", { body: { title: "New: shared with 3A", content: "For the new household.", sectionId: h.section.id, visibility: "units", recipientUnitIds: [h.unit.id] } }),
    );
    expect(forIt.status).toBe(200);

    await h.signInAs.unit();
    const text = pageText(await DashboardPage());

    for (const title of ["New: for the building", "New: for the tenant rep", "New: for 2B", "New: a draft", "New: shared with 3A"]) {
      expect(text).toContain(title);
    }
    expect(titlesIn(text)).toEqual(["building"]);
    for (const response of [...Object.values(own), forIt]) {
      expect(pageText(await postPage((await response.json()).id))).toContain("New: ");
    }
  });

  it("reads a post that named the unit after the rotation, while nobody had registered it", async () => {
    const h = await household();
    await rotateDoorCode(h);
    await h.signInAs.friend();
    const response = await createPostRoute(
      apiRequest("/api/posts", { body: { title: "Welcome to the building", content: "Knock on 2B.", sectionId: h.section.id, visibility: "units", recipientUnitIds: [h.unit.id] } }),
    );
    expect(response.status).toBe(200);
    const { id } = await response.json();

    await moveIn(h.unit, "next_3a");

    expect(pageText(await postPage(id))).toContain("Welcome to the building");
    expect(titlesIn(pageText(await DashboardPage()))).toEqual(["building"]);
  });

  it("starts over at the next rotation: what the account in between wrote for the tenant rep is not the third household's", async () => {
    const h = await afterRotation();
    await h.signInAs.unit();
    const response = await createPostRoute(
      apiRequest("/api/posts", { body: { title: "Second household, for the rep", content: "Ours.", sectionId: h.section.id, visibility: "admin_only" } }),
    );
    const { id } = await response.json();
    expect(pageText(await postPage(id))).toContain("Second household, for the rep");

    await rotateDoorCode(h);
    await moveIn(h.unit, "third_3a");

    await expect(postPage(id)).rejects.toMatchObject(NOT_FOUND);
    await h.signInAs.tenantRep();
    expect(pageText(await postPage(id))).toContain("Second household, for the rep");
  });
});

describe("a unit whose door code was never rotated", () => {
  it("sees its own posts at every level, even one written in the very millisecond its door code was issued", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    const unit = await createUnit(building.id);
    for (const level of LEVELS) {
      await createPost(section, { unitId: unit.id, title: `At once: ${level}`, visibility: level, createdAt: unit.qrTokenCreatedAt });
    }
    await signInAsUnit(unit);

    const text = pageText(await DashboardPage());

    for (const level of LEVELS) expect(text).toContain(`At once: ${level}`);
  });

  it("is given by getSession() the moment its door code was issued, which registering does not change", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { isRegistered: false });

    await moveIn(unit, "first_tenant");

    expect(await getSession()).toMatchObject({ type: "unit", unitId: unit.id, since: unit.qrTokenCreatedAt });
    expect((await prisma.unit.findUniqueOrThrow({ where: { id: unit.id } })).qrTokenCreatedAt).toEqual(unit.qrTokenCreatedAt);
  });
});

describe("a unit as a viewer, built by hand", () => {
  // What code without a session does: the notifications for each recipient.
  const viewerOf = (unit: { id: string; buildingId: string }, since: Date): PostViewer => ({ type: "unit", unitId: unit.id, buildingId: unit.buildingId, since });
  const titlesFor = async (viewer: PostViewer) =>
    titlesIn((await prisma.post.findMany({ where: postVisibilityWhere(viewer), select: { title: true } })).map((post) => post.title).join("\n"));

  it("sees what only its account may read from `since` on: its own posts below the building level, and the posts that name it", async () => {
    const h = await household();
    const afterAll = new Date(Date.now() + 1000);

    expect(await titlesFor(viewerOf(h.unit, h.unit.qrTokenCreatedAt))).toEqual(["building", "admin_only", "units", "draft", "shared"]);
    expect(await titlesFor(viewerOf(h.unit, afterAll))).toEqual(["building"]);
    // Each of them on its own date: the one dated exactly `since` is the account's, the ones before are not.
    for (const thing of ["admin_only", "units", "draft", "shared"] as const) {
      const at = h.posts[thing].createdAt;
      expect([thing, await canViewPost(viewerOf(h.unit, at), h.posts[thing].id)]).toEqual([thing, true]);
      expect([thing, await canViewPost(viewerOf(h.unit, new Date(at.getTime() + 1)), h.posts[thing].id)]).toEqual([thing, false]);
    }
    // A post for the whole building is the building's, whenever it was written.
    expect(await canViewPost(viewerOf(h.unit, afterAll), h.posts.building.id)).toBe(true);
  });

  it("is shown nothing but the building's posts when it says nothing usable about `since`", async () => {
    const h = await household();
    const without = { type: "unit", unitId: h.unit.id, buildingId: h.building.id } as unknown as PostViewer;
    const notADate = { ...without, since: new Date("never") } as PostViewer;
    const text = { ...without, since: "2020-01-01" } as unknown as PostViewer;

    for (const viewer of [without, notADate, text]) {
      expect(await titlesFor(viewer)).toEqual(["building"]);
      expect(await prisma.report.count({ where: reportVisibilityWhere(viewer as ReportViewer) })).toBe(0);
      const forTheVault = viewer as Parameters<typeof vaultWhere>[0];
      expect(await prisma.vaultDocument.findMany({ where: vaultWhere(forTheVault), select: { title: true } })).toEqual([{ title: MINUTES }]);
      expect(await prisma.vaultDocument.count({ where: keptVaultWhere(forTheVault) })).toBe(0);
    }
  });

  it("sees the reports its unit sent from `since` on", async () => {
    const h = await household();
    const count = (since: Date) => prisma.report.count({ where: reportVisibilityWhere({ type: "unit", unitId: h.unit.id, buildingId: h.building.id, since }) });

    expect(await count(h.unit.qrTokenCreatedAt)).toBe(1);
    expect(await count(h.report.createdAt)).toBe(1);
    expect(await count(new Date(h.report.createdAt.getTime() + 1))).toBe(0);
  });
});

// ─── Sent reports ────────────────────────────────────────────────────────────

const REPORT_READERS: { viewer: Viewer; who: string; before: boolean; after: boolean }[] = [
  { viewer: "unit", who: "unit 3A itself", before: true, after: false },
  { viewer: "friend", who: "another unit", before: false, after: false },
  { viewer: "tenantRep", who: "the tenant rep", before: true, after: true },
  { viewer: "systemAdmin", who: "a system admin who has entered the building", before: true, after: true },
  { viewer: "mgmtRep", who: "a management rep", before: false, after: false },
];

const REPORT_CASES = REPORT_READERS.flatMap((reader) =>
  (["before", "after"] as const).map((stage) => ({ viewer: reader.viewer, who: reader.who, stage, when: STAGES[stage].when, sees: reader[stage] })),
);

describe.each(REPORT_CASES)("the report unit 3A sent, for $who, $when", ({ viewer, stage, sees }) => {
  it(sees ? "is read with its text and its recipient" : "is not there", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();
    const session = (await getSession())!;

    const report = await readReport(session, h.report.id);
    const listed = await listReports(session);

    if (!sees) {
      expect(report).toBeNull();
      return expect(listed).toEqual([]);
    }
    expect(report).toMatchObject({ id: h.report.id, subject: REPORT, message: REPORT_TEXT, recipient: LANDLORD, sender: { unit: "3A" } });
    expect(listed.map(({ id }) => id)).toEqual([h.report.id]);
  });

  it(sees ? "has a page and is on the list" : "has no page, and the list neither shows nor reads it", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();

    if (sees) {
      const text = pageText(await reportPage(h.report.id));
      expect(text).toContain(REPORT_TEXT);
      expect(text).toContain(LANDLORD);
      return expect(pageText(await ReportsPage())).toContain(REPORT);
    }
    await expect(reportPage(h.report.id)).rejects.toMatchObject(NOT_FOUND);
    // A management rep is not told the page exists; a unit is shown its own, empty list.
    if (viewer === "mgmtRep") return expect(ReportsPage()).rejects.toMatchObject(NOT_FOUND);
    const read = await rowsReadBy(() => ReportsPage());
    for (const secret of [REPORT, REPORT_TEXT, LANDLORD, h.report.id]) {
      expect(pageText(await ReportsPage())).not.toContain(secret);
      expect(read).not.toContain(secret);
    }
  });

  it(sees ? "can be marked" : "cannot be marked, and the attempt changes nothing", async () => {
    const h = await STAGES[stage].world();
    await h.signInAs[viewer]();

    const { response, changes } = await changesBy(() => mark(h.report.id, "resolved"));

    if (sees) return expect(response.status).toBe(200);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Report not found" });
    expect(changes).toEqual([]);
  });
});

describe("the reports of a unit whose door code was rotated", () => {
  it("are all still in the tenant rep's inbox, under the unit's label", async () => {
    const h = await afterRotation();
    await h.signInAs.tenantRep();

    expect(await listReports((await getSession())!)).toMatchObject([{ id: h.report.id, subject: REPORT, sender: { unit: "3A" }, status: "replied" }]);
  });

  it("are joined on the next household's list by the ones it sends itself, and by no other", async () => {
    const h = await afterRotation();
    const own = await createReport(h.building.id, { unitId: h.unit.id, subject: "The new household's own report" });
    await h.signInAs.unit();

    const text = pageText(await ReportsPage());

    expect(text).toContain("The new household's own report");
    expect(text).not.toContain(REPORT);
    expect((await mark(own.id, "replied")).status).toBe(200);
  });
});

// ─── The audit log ───────────────────────────────────────────────────────────

/** The log as whoever is signed in reads it, oldest entry first: its kind, the detail line and the post's title. */
async function logLines() {
  const log = await readAuditLog((await getSession())!);
  return log!.lines
    .map((line) => ({ kind: line.kind, detail: auditWording(line, appStrings).detail, post: line.post?.title ?? null }))
    .reverse();
}

const PRIVATE = { detail: null, post: null };

describe("the audit log entries about unit 3A", () => {
  it("give their details to the unit itself before its door code is rotated", async () => {
    const h = await household();
    await h.signInAs.unit();

    expect(await logLines()).toEqual([
      { kind: "post_status_changed", detail: "Post by Unit 3A: from Reported to Acknowledged", post: TITLES.admin_only },
      { kind: "report_status_changed", detail: "Report by Unit 3A: from Sent to Replied", post: null },
    ]);
  });

  it("keep from the next household what was recorded for the last one, and tell it of the rotation that began its own account", async () => {
    const h = await afterRotation();
    await h.signInAs.unit();

    expect(await logLines()).toEqual([
      { kind: "post_status_changed", ...PRIVATE },
      { kind: "report_status_changed", ...PRIVATE },
      { kind: "unit_qr_rotated", detail: "Unit 3A", post: null },
    ]);
    const text = pageText(await logPage());
    expect(text).not.toContain("Acknowledged");
    expect(text).not.toContain("Replied");
    expect(text).not.toContain(TITLES.admin_only);
    expect(text).toContain("Details are private");
  });

  it.each(["tenantRep", "systemAdmin"] as const)("still give %s every detail after the rotation", async (viewer) => {
    const h = await afterRotation();
    await h.signInAs[viewer]();

    expect(await logLines()).toEqual([
      { kind: "post_status_changed", detail: "Post by Unit 3A: from Reported to Acknowledged", post: TITLES.admin_only },
      { kind: "report_status_changed", detail: "Report by Unit 3A: from Sent to Replied", post: null },
      { kind: "unit_qr_rotated", detail: "Unit 3A", post: null },
    ]);
  });

  it.each(["before", "after"] as const)("tell another unit that something was done and nothing more, %s the rotation", async (stage) => {
    const h = await STAGES[stage].world();
    await h.signInAs.other();

    const lines = await logLines();

    expect(lines.length).toBe(stage === "before" ? 2 : 3);
    for (const line of lines) expect(line).toMatchObject(PRIVATE);
  });

  it.each(["before", "after"] as const)("are not there for a management rep, %s the rotation", async (stage) => {
    const h = await STAGES[stage].world();
    await h.signInAs.mgmtRep();

    expect(await readAuditLog((await getSession())!)).toBeNull();
    await expect(logPage()).rejects.toMatchObject(NOT_FOUND);
  });

  it("recorded after the rotation, about what the last household left, name no unit: the next household is not the unit concerned", async () => {
    const h = await afterRotation();
    await h.signInAs.tenantRep();
    expect((await moderate(h.posts.admin_only.id, { action: "pin" })).status).toBe(200);
    expect((await mark(h.report.id, "resolved")).status).toBe(200);
    expect((await thread(h.report.id, { title: "Heat" })).status).toBe(200);
    expect((await moderate(h.posts.admin_only.id, { action: "delete" })).status).toBe(200);

    const recorded = (await auditEntries()).slice(-4);
    expect(recorded.map(({ kind, unitId, restricted }) => ({ kind, unitId, restricted }))).toEqual([
      { kind: "post_pinned", unitId: null, restricted: true },
      { kind: "report_status_changed", unitId: null, restricted: true },
      { kind: "report_threaded", unitId: null, restricted: true },
      { kind: "post_deleted", unitId: null, restricted: true },
    ]);
    // The tenant rep is told as before.
    expect((await logLines()).slice(-4)).toEqual([
      { kind: "post_pinned", detail: "Post by Unit 3A", post: null },
      { kind: "report_status_changed", detail: "Report by Unit 3A: from Replied to Resolved", post: null },
      { kind: "report_threaded", detail: "Report by Unit 3A", post: null },
      { kind: "post_deleted", detail: "Post by Unit 3A", post: null },
    ]);

    await h.signInAs.unit();
    expect((await logLines()).slice(-4)).toEqual([
      { kind: "post_pinned", ...PRIVATE },
      { kind: "report_status_changed", ...PRIVATE },
      { kind: "report_threaded", ...PRIVATE },
      { kind: "post_deleted", ...PRIVATE },
    ]);
  });

  it("recorded about what the next household writes and sends itself are for it, as they were for the last one", async () => {
    const h = await afterRotation();
    const post = await createPost(h.section, { unitId: h.unit.id, title: "The new household's own", visibility: "admin_only", status: "reported" });
    const report = await createReport(h.building.id, { unitId: h.unit.id, subject: "The new household's own report" });
    await h.signInAs.tenantRep();
    expect((await moderate(post.id, { action: "status", value: "fixed" })).status).toBe(200);
    expect((await mark(report.id, "replied")).status).toBe(200);
    expect((await auditEntries()).slice(-2)).toMatchObject([
      { kind: "post_status_changed", unitId: h.unit.id, restricted: true },
      { kind: "report_status_changed", unitId: h.unit.id, restricted: true },
    ]);

    await h.signInAs.unit();

    expect((await logLines()).slice(-2)).toEqual([
      { kind: "post_status_changed", detail: "Post by Unit 3A: from Reported to Fixed", post: "The new household's own" },
      { kind: "report_status_changed", detail: "Report by Unit 3A: from Sent to Replied", post: null },
    ]);
  });

  it("recorded about a post of the last household that the whole building reads still name the unit, and are for everyone", async () => {
    const h = await afterRotation();
    await h.signInAs.tenantRep();
    expect((await moderate(h.posts.building.id, { action: "pin" })).status).toBe(200);

    expect((await auditEntries()).at(-1)).toMatchObject({ kind: "post_pinned", unitId: h.unit.id, restricted: false });
    for (const viewer of ["unit", "other"] as const) {
      await h.signInAs[viewer]();
      expect((await logLines()).at(-1)).toEqual({ kind: "post_pinned", detail: "Post by Unit 3A", post: TITLES.building });
    }
  });
});

// ─── The vault ───────────────────────────────────────────────────────────────

describe("the vault of a unit whose door code is rotated", () => {
  it("is the unit's own before the rotation", async () => {
    const h = await household();
    await h.signInAs.unit();

    expect((await fetchFile(h.documents.own.id)).status).toBe(200);
    expect(pageText(await VaultPage())).toContain(LEASE);
  });

  it("is emptied by the rotation itself: the files are deleted from the store then, not at somebody's next upload", async () => {
    const h = await household();

    await rotateDoorCode(h);

    expect((await vaultRows()).map((row) => row.title)).toEqual([MINUTES]);
    expect(store.has(h.documents.own.pathname)).toBe(false);
    expect(store.has(h.documents.tenants.pathname)).toBe(true);
  });

  it("starts empty for the next household, which still reads the building's documents for all tenants", async () => {
    const h = await afterRotation();
    await h.signInAs.unit();

    expect((await fetchFile(h.documents.own.id)).status).toBe(404);
    expect((await fetchFile(h.documents.tenants.id)).status).toBe(200);
    const text = pageText(await VaultPage());
    expect(text).not.toContain(LEASE);
    expect(text).toContain(MINUTES);
  });

  it("is out of the next household's reach even where there is no store to delete from", async () => {
    vi.stubEnv("VAULT_READ_WRITE_TOKEN", "");
    const h = await afterRotation();
    await h.signInAs.unit();

    // The row is still there: it is the only record of a file that could not be deleted.
    expect((await vaultRows()).map((row) => row.title).sort()).toEqual([LEASE, MINUTES].sort());
    expect(await prisma.vaultDocument.findMany({ where: vaultWhere(await vaultViewer((await getSession())!)), select: { title: true } })).toEqual([{ title: MINUTES }]);
    expect(pageText(await VaultPage())).not.toContain(LEASE);
  });

  it("takes the next household's own documents, counted against room of its own", async () => {
    const h = await afterRotation();
    await h.signInAs.unit();

    const response = await authorizeUpload(apiRequest("/api/vault/uploads", { body: { title: "Our new lease", contentType: "application/pdf", size: 120_000 } }));

    expect(response.status).toBe(201);
    const [mine] = (await vaultRows()).filter((row) => row.unitId === h.unit.id);
    expect(mine).toMatchObject({ title: "Our new lease", ownerSince: (await prisma.unit.findUniqueOrThrow({ where: { id: h.unit.id } })).qrTokenCreatedAt });
  });
});

// ─── The rotation itself ─────────────────────────────────────────────────────

// Offices, committee seats and votes hold the date of the account they belong to and are
// matched with it (src/lib/governance.ts, src/lib/motions.ts), as vault documents are: the
// rotation has nothing to delete, and nextAccountStart() nothing to date itself after.
describe("the office, the committee seat and the vote of a unit whose door code is rotated", () => {
  async function inAssociation() {
    const h = await household();
    await setMode(h.building.id, "association");
    await createOffice(h.unit, "treasurer");
    await createCommittee(h.building, "Safety", [h.unit, h.friend]);
    const voters = [{ unit: h.unit }, { unit: h.friend }];
    const voted = await createOpenMotion(h.building, voters, { title: "Voted by 3A" });
    const waiting = await createOpenMotion(h.building, voters, { title: "Not voted by 3A" });
    await h.signInAs.unit();
    expect((await vote(voted.id)).status).toBe(201);
    return { ...h, voted, waiting };
  }
  const vote = (id: string) => voteRoute(apiRequest("/api/x", { body: { choice: "no" } }), withId(id));

  it("are its own before the rotation", async () => {
    const h = await inAssociation();
    await h.signInAs.friend();
    const offices = pageText(await OfficesPage());
    expect(offices).toMatch(/Treasurer.*3A/);
    expect(offices).toContain("2B, 3A");
    await h.signInAs.unit();
    expect(pageText(await MotionPage(withId(h.voted.id)))).toContain("Your unit voted: No.");
  });

  it("are not the next household's: the office is vacant, the seat empty, and it cannot vote or read a vote as its own", async () => {
    const h = await inAssociation();
    await rotateDoorCode(h);
    await moveIn(h.unit, "next_3a");

    for (const reader of ["unit", "friend", "tenantRep"] as const) {
      await h.signInAs[reader]();
      const offices = await OfficesPage();
      expect(elementsNamed(offices, "VacateOffice"), reader).toEqual([]);
      // The keeper's form still offers the unit by its label: only the list of who sits is asked.
      const listed = elementsNamed(offices, "p").map((line) => pageText(line));
      expect(listed.filter((line) => line.includes("3A")), reader).toEqual([]);
      expect(listed.filter((line) => line.includes("2B")), reader).toHaveLength(1);
    }

    await h.signInAs.unit();
    for (const motion of [h.voted, h.waiting]) {
      expect((await vote(motion.id)).status).toBe(403);
      const text = pageText(await MotionPage(withId(motion.id)));
      expect(text).toContain("was not on the list of voters");
      expect(text).not.toMatch(/Your unit (has )?voted/);
    }
    // What the building is told stays: that 3A voted, while it is a roll call.
    expect(pageText(await MotionPage(withId(h.voted.id)))).toContain("3A");
    expect(await prisma.motionVote.count()).toBe(1);
  });
});

// An account that writes messages holds the date of its unit's door code too, and is matched
// with it (src/lib/messages.ts). The rotation deletes the browsers it read them in, and with
// them every copy it had. The rest of what ends an account is in b14-ends.test.ts.
describe("the messages of a unit whose door code is rotated", () => {
  async function writing() {
    const h = await household();
    const passwordHash = await passwordHashFor(PASSWORD);
    await prisma.unit.updateMany({ data: { passwordHash } });
    await prisma.admin.updateMany({ data: { passwordHash } });
    const [own, friend, rep] = [await browserOfUnit(h.unit), await browserOfUnit(h.friend), await browserOfAdmin(h.tenantRep)];
    for (const other of [friend, rep]) {
      await own.send(other.account(), "From 3A");
      expect(await reads(other, own)).toEqual(["From 3A"]);
      await other.send(own.account(), "To 3A");
    }
    return { h, own, friend, rep };
  }

  it("are read by it, and by whom it wrote to, before the rotation", async () => {
    const { own, friend, rep } = await writing();

    for (const other of [friend, rep]) {
      expect(await reads(own, other)).toEqual(["From 3A", "To 3A"]);
      expect(await reads(other, own)).toEqual(["From 3A", "To 3A"]);
    }
  });

  it("stay with whom it wrote to, who can write to that account no more, and with nobody else", async () => {
    const { h, own, friend, rep } = await writing();
    const former = own.account();
    const before = await countMessages();
    await rotateDoorCode(h);

    expect(await refusalOf(own.look())).toBe("session");
    for (const other of [friend, rep]) {
      expect(await reads(other, former)).toEqual(["From 3A", "To 3A"]);
      expect(await refusalOf(other.send(former, "Are you there?"))).toBe("closed");
    }
    // Four messages, and of each the writer's copy or the reader's: 3A's are gone.
    expect(await countMessages()).toEqual({ ...before, browsers: before.browsers - 1, envelopes: before.envelopes - 4 });
  });

  it("are not the next household's, in the browser of the last one or in its own: it begins with nobody", async () => {
    const { h, own, friend, rep } = await writing();
    const former = own.account();
    await rotateDoorCode(h);
    await moveIn(h.unit, "next_3a");
    await prisma.unit.update({ where: { id: h.unit.id }, data: { passwordHash: await passwordHashFor(PASSWORD) } });

    const next = await pageOfUnit(h.unit, { store: own.store });
    expect([next.tag === own.tag, await next.isOn()]).toEqual([false, false]);
    await next.turnOn(PASSWORD);
    const view = await next.look();
    expect(next.account()).not.toBe(former);
    expect(view.people.map(({ account, name, unread }) => ({ account, name, unread })).sort((a, b) => a.name!.localeCompare(b.name!))).toEqual([
      { account: rep.account(), name: "", unread: 0 },
      { account: friend.account(), name: "2B", unread: 0 },
    ]);
    for (const other of [friend, rep]) expect(await reads(next, other)).toEqual([]);
    expect(await refusalOf(next.look(former))).toBe("account");
  });
});

describe("POST /api/admin/units/[id]/rotate", () => {
  /** The household, with more on its draft than the fixture gives it, and translations made of two posts. */
  async function householdWithMore() {
    const h = await household();
    await signInAsUnit(h.unit);
    signOut();
    await prisma.passwordResetToken.create({ data: { tokenHash: "a".repeat(64), unitId: h.unit.id, expiresAt: new Date(Date.now() + 60_000) } });
    await prisma.image.create({ data: { postId: h.posts.draft.id, url: "https://store.example.test/uploads/draft.jpg" } });
    // A draft that was addressed, then saved again as a draft.
    await prisma.postRecipient.create({ data: { postId: h.posts.draft.id, unitId: h.friend.id } });
    // Another unit's draft: none of this rotation's business.
    await createPost(h.section, { unitId: h.friend.id, title: "A draft of unit 2B", visibility: "draft" });
    const translated = (sourceType: string, sourceId: string) =>
      prisma.translation.create({ data: { lang: "es", sourceType, sourceId, sourceHash: `${sourceType}-${sourceId}`, content: "En español" } });
    const translations = {
      draftTitle: await translated("post_title", h.posts.draft.id),
      draftBody: await translated("post_body", h.posts.draft.id),
      repOnlyTitle: await translated("post_title", h.posts.admin_only.id),
      sharedBody: await translated("post_body", h.posts.shared.id),
    };
    return { ...h, translations };
  }

  it("deletes the unit's drafts with everything that hangs off them, its vault documents and its account, and nothing else", async () => {
    const h = await householdWithMore();
    await h.signInAs.tenantRep();

    const { response, changes } = await changesBy(() => rotate(h.unit.id));

    expect(response.status).toBe(200);
    expect(changes.map(({ change, table }) => `${change} ${table}`).sort()).toEqual(
      [
        "added audit_log",
        "changed units",
        "removed sessions",
        "removed password_reset_tokens",
        "removed posts",
        "removed comments",
        "removed images",
        "removed post_recipients",
        "removed translations",
        "removed translations",
        "removed vault_documents",
      ].sort(),
    );
    const removed = (table: string) => changes.filter((entry) => entry.change === "removed" && entry.table === table).map(({ row }) => row.id);
    expect(removed("posts")).toEqual([h.posts.draft.id]);
    expect(removed("comments")).toEqual([h.comments.draft.id]);
    expect(removed("translations").sort()).toEqual([h.translations.draftTitle.id, h.translations.draftBody.id].sort());
    expect(removed("vault_documents")).toEqual([h.documents.own.id]);
    // What others can read is where it was: the tenant rep's posts and reports, the units'
    // shared posts, and the unit's name on the posts that named it.
    expect(await prisma.post.count({ where: { id: { in: [h.posts.building.id, h.posts.admin_only.id, h.posts.units.id, h.posts.shared.id] } } })).toBe(4);
    expect(await prisma.postRecipient.count({ where: { unitId: h.unit.id } })).toBe(1);
    expect(await prisma.report.count()).toBe(1);
  });

  it("records one entry, which says nothing of the drafts: no admin is ever told that a unit has one", async () => {
    const h = await household();
    await h.signInAs.tenantRep();

    await rotate(h.unit.id);

    expect((await auditEntries()).at(-1)).toEqual({
      kind: "unit_qr_rotated",
      buildingId: h.building.id,
      actorRole: "tenant_rep",
      actorId: h.tenantRep.id,
      postId: null,
      unitId: h.unit.id,
      subjectId: h.unit.id,
      restricted: true,
      details: { unit: { unit: "3A" } },
    });
  });

  it.each([
    ["the unit itself", (h: World) => h.signInAs.unit(), 401],
    ["another unit", (h: World) => h.signInAs.other(), 401],
    ["a management rep", (h: World) => h.signInAs.mgmtRep(), 403],
    ["nobody", async () => signOut(), 401],
    ["the tenant rep of another building", async () => signInAsAdmin(await createAdmin("tenant_rep", (await createBuilding()).id)), 404],
  ] as const)("is refused for %s, and then changes nothing: no draft is deleted", async (_who, signIn, status) => {
    const h = await householdWithMore();
    await signIn(h);

    const { response, changes } = await changesBy(() => rotate(h.unit.id));

    expect(response.status).toBe(status);
    expect(changes).toEqual([]);
    expect(store.has(h.documents.own.pathname)).toBe(true);
  });

  describe("when its entry cannot be written", () => {
    // The refusal is a trigger, and it outlives the test that set it.
    afterEach(acceptAuditEntries);

    it("deletes no draft, ends no account and leaves the vault alone", async () => {
      const h = await householdWithMore();
      await h.signInAs.tenantRep();
      await refuseAuditEntries();
      const before = await everyRow();

      await expect(rotate(h.unit.id)).rejects.toThrow(/the entry could not be written/);

      expect(rowsChanged(before, await everyRow())).toEqual([]);
      expect(store.has(h.documents.own.pathname)).toBe(true);
      await h.signInAs.unit();
      expect(pageText(await postPage(h.posts.draft.id))).toContain(TITLES.draft);
    });
  });

  const NOON = new Date("2026-12-01T12:00:00.000Z");

  it("begins the next account after everything the last one left, even what is dated in the very millisecond of the rotation", async () => {
    // The clock stands still: every row is dated in the same millisecond, the rotation
    // included. On dates alone nothing would tell the last household's posts from the next one's.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
    const h = await household();

    await rotateDoorCode(h);

    const { qrTokenCreatedAt: since } = await prisma.unit.findUniqueOrThrow({ where: { id: h.unit.id } });
    expect(since.getTime()).toBeGreaterThan(NOON.getTime());
    // The new household arrives a minute later.
    vi.setSystemTime(new Date(NOON.getTime() + 60_000));
    await moveIn(h.unit, "next_3a");
    const session = (await getSession())!;
    expect(titlesIn(pageText(await DashboardPage()))).toEqual(["building"]);
    for (const thing of ["admin_only", "units", "draft", "shared"] as const) {
      expect([thing, await canViewPost(session, h.posts[thing].id)]).toEqual([thing, false]);
    }
    expect(await listReports(session)).toEqual([]);
    expect((await readAuditLog(session))!.lines.filter((line) => line.details !== null)).toEqual([]);
  });

  // One of each kind of row that is a unit's account's, dated five seconds after the
  // rotation: what a server whose clock runs ahead would have written just before it.
  const AHEAD = new Date(NOON.getTime() + 5000);
  type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
  const DATED_AHEAD: [string, (h: World) => Promise<(session: Session) => Promise<void>>][] = [
    [
      "a post of its own for the tenant rep",
      async (h) => {
        const post = await createPost(h.section, { unitId: h.unit.id, title: "Dated ahead", visibility: "admin_only", createdAt: AHEAD });
        return async (session) => expect(await canViewPost(session, post.id)).toBe(false);
      },
    ],
    [
      "a post another unit shared with it",
      async (h) => {
        const post = await createPost(h.section, { unitId: h.friend.id, title: "Dated ahead", visibility: "units", recipients: { create: [{ unitId: h.unit.id }] }, createdAt: AHEAD });
        return async (session) => expect(await canViewPost(session, post.id)).toBe(false);
      },
    ],
    [
      "a report it sent",
      async (h) => {
        const report = await createReport(h.building.id, { unitId: h.unit.id, subject: "Dated ahead", createdAt: AHEAD });
        return async (session) => expect(await readReport(session, report.id)).toBeNull();
      },
    ],
    [
      "an entry about it in the admin log",
      async (h) => {
        const entry = await prisma.auditLogEntry.create({
          data: { buildingId: h.building.id, kind: "post_pinned", actorRole: "tenant_rep", actorId: h.tenantRep.id, unitId: h.unit.id, restricted: true, details: { author: { unit: "3A" } }, createdAt: AHEAD },
        });
        return async (session) => expect((await readAuditLog(session))!.lines.find((line) => line.id === entry.id)).toMatchObject({ details: null });
      },
    ],
  ];

  it.each(DATED_AHEAD)("begins the next account after %s, whatever date a server's clock gave it", async (_what, leave) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
    const h = await household();
    const expectItHidden = await leave(h);

    await rotateDoorCode(h);

    const { qrTokenCreatedAt: since } = await prisma.unit.findUniqueOrThrow({ where: { id: h.unit.id } });
    expect(since.getTime()).toBeGreaterThan(AHEAD.getTime());
    vi.setSystemTime(new Date(NOON.getTime() + 60_000));
    await moveIn(h.unit, "next_3a");
    await expectItHidden((await getSession())!);
  });

  it("gives the unit a later door code date every time, even twice in one millisecond", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    const dates = [unit.qrTokenCreatedAt.getTime()];

    for (let n = 0; n < 2; n++) {
      expect((await rotate(unit.id)).status).toBe(200);
      dates.push((await prisma.unit.findUniqueOrThrow({ where: { id: unit.id } })).qrTokenCreatedAt.getTime());
    }

    expect(dates[1]).toBeGreaterThan(dates[0]);
    expect(dates[2]).toBeGreaterThan(dates[1]);
  });

  it("leaves the tenant rep's counts for the unit as they were: its drafts were never among them", async () => {
    const h = await household();
    await h.signInAs.tenantRep();
    const countsFor3A = async () => {
      const units: { id: string; _count: { posts: number; comments: number } }[] = await (await adminUnits()).json();
      return units.find((unit) => unit.id === h.unit.id)?._count;
    };
    const before = await countsFor3A();

    await rotate(h.unit.id);

    expect(before).toEqual({ posts: 2, comments: 2 });
    expect(await countsFor3A()).toEqual(before);
  });
});
