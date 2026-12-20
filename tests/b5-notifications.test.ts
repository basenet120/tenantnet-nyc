import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { acceptEmail, linksIn, sentEmails } from "./helpers/outbox";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Phases B5 and B6, in email: who is written to about a post at each level, about a post in
// a tenant-only section, and what the weekly digest holds for each admin. Nobody is told of
// a post, not even that it exists, unless they could open it on the site.

// No email leaves the machine: the Resend client is replaced by these two.
const { send, sendBatch, afterTasks } = vi.hoisted(() => ({
  send: vi.fn(),
  sendBatch: vi.fn(),
  afterTasks: [] as (() => unknown)[],
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send: sendBatch };
  },
}));

// after() only works inside a real request. Here it keeps the work it is given and
// responseSent() runs it.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => void afterTasks.push(task),
}));

async function responseSent() {
  for (const task of afterTasks.splice(0)) await task();
}

const SECRET = "a-test-cron-secret";
const SITE = "https://tenants.example.test";

/** @/lib/email reads RESEND_API_KEY when it is first loaded, so the routes are loaded after the key is set. */
async function loadRoutes() {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.resetModules();
  const [posts, post, comments, adminPost, bulletin, digest, sections] = await Promise.all([
    import("@/app/api/posts/route"),
    import("@/app/api/posts/[id]/route"),
    import("@/app/api/comments/route"),
    import("@/app/api/admin/posts/[id]/route"),
    import("@/app/api/admin/bulletin/route"),
    import("@/app/api/cron/weekly-digest/route"),
    import("@/app/api/admin/sections/route"),
  ]);
  const withId = (id: string) => ({ params: Promise.resolve({ id }) });
  return {
    createPost: (body: unknown) => posts.POST(apiRequest("/api/posts", { body })),
    saveDraft: (id: string, body: unknown) => post.PUT(apiRequest(`/api/posts/${id}`, { method: "PUT", body }), withId(id)),
    createComment: (body: unknown) => comments.POST(apiRequest("/api/comments", { body })),
    updatePost: (id: string, body: unknown) => adminPost.PATCH(apiRequest(`/api/admin/posts/${id}`, { method: "PATCH", body }), withId(id)),
    createBulletin: (body: unknown) => bulletin.POST(apiRequest("/api/admin/bulletin", { body })),
    sendDigest: () => digest.GET(apiRequest("/api/cron/weekly-digest", { headers: { authorization: `Bearer ${SECRET}` } })),
    updateSection: (body: unknown) => sections.PUT(apiRequest("/api/admin/sections", { method: "PUT", body })),
  };
}

let routes: Awaited<ReturnType<typeof loadRoutes>>;
beforeAll(async () => {
  routes = await loadRoutes();
});

beforeEach(() => {
  afterTasks.length = 0;
  acceptEmail(send, sendBatch);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
  vi.stubEnv("CRON_SECRET", SECRET);
});

/**
 * A building in which everyone has asked for every email: the author (3B), a unit the
 * author can name (4C), another unit (5D), a tenant rep and a management rep who both have
 * every new post forwarded and take the weekly digest.
 */
async function world() {
  const building = await createBuilding({ name: "Test Building" });
  const section = await createSection(building.id, { name: "Maintenance", hasIssueTracking: true });
  const author = await createUnit(building.id, { label: "3B", email: "author@example.test" });
  const named = await createUnit(building.id, { label: "4C", email: "named@example.test" });
  const other = await createUnit(building.id, { label: "5D", email: "other@example.test" });
  const everything = { autoForwardPosts: true, notifyDigest: true };
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: "rep@example.test", ...everything });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: "mgmt@example.test", ...everything });
  return { building, section, author, named, other, tenantRep, mgmtRep };
}

const emails = () => sentEmails(send, sendBatch);
const recipients = () => emails().map((email) => email.to).sort();
const emailTo = (address: string) => {
  const found = emails().filter((email) => email.to === address);
  expect(found).toHaveLength(1);
  return found[0];
};

const NOISE = { title: "Noise through our shared wall", content: "After midnight, most nights." };

describe("a new post", () => {
  it("open to the building is emailed to every other unit and forwarded to both admins", async () => {
    const { section, author } = await world();
    await signInAsUnit(author);

    await routes.createPost({ ...NOISE, sectionId: section.id, visibility: "building" });
    await responseSent();

    expect(recipients()).toEqual(["mgmt@example.test", "named@example.test", "other@example.test", "rep@example.test"]);
  });

  it("for the tenant rep only is forwarded to the tenant rep, and reaches no unit and no management rep", async () => {
    const { section, author } = await world();
    await signInAsUnit(author);

    await routes.createPost({ ...NOISE, sectionId: section.id, visibility: "admin_only" });
    await responseSent();

    expect(recipients()).toEqual(["rep@example.test"]);
  });

  it("to named units is emailed to those units, and to no other unit and no admin", async () => {
    const { section, author, named } = await world();
    await signInAsUnit(author);

    const { id } = await (await routes.createPost({ ...NOISE, sectionId: section.id, visibility: "units", recipientUnitIds: [named.id] })).json();
    await responseSent();

    // Everyone else has every email on: the other unit, and both admins forward everything.
    expect(recipients()).toEqual(["named@example.test"]);
    const email = emailTo("named@example.test");
    // It says that the post is for them, and not for the building.
    expect(email.subject).toBe("New post for your unit in Maintenance: Noise through our shared wall");
    expect(email.html).toContain("Only your unit and the other units its author chose can read this post.");
    expect(email.html).toContain("Unit 3B");
    expect(email.html).not.toContain("After midnight");
    expect(linksIn(email.html)).toContain(`${SITE}/post/${id}`);
  });

  it("to named units is not emailed to a named unit that turned new-post emails off", async () => {
    const { section, author, named, other } = await world();
    await prisma.unit.update({ where: { id: named.id }, data: { notifyNewPosts: false } });
    await signInAsUnit(author);

    await routes.createPost({ ...NOISE, sectionId: section.id, visibility: "units", recipientUnitIds: [named.id, other.id] });
    await responseSent();

    expect(recipients()).toEqual(["other@example.test"]);
  });

  it("open to the building does not carry the line that is for named units", async () => {
    const { section, author } = await world();
    await signInAsUnit(author);

    await routes.createPost({ ...NOISE, sectionId: section.id });
    await responseSent();

    expect(emailTo("named@example.test").subject).toBe("New post in Maintenance: Noise through our shared wall");
    for (const email of emails()) expect(email.html).not.toContain("Only your unit");
  });

  it("saved as a draft is emailed to nobody, however often it is saved", async () => {
    const { section, author } = await world();
    await signInAsUnit(author);

    const { id } = await (await routes.createPost({ ...NOISE, sectionId: section.id, visibility: "draft" })).json();
    await responseSent();
    const again = await routes.saveDraft(id, { ...NOISE, title: "Noise, again", sectionId: section.id, visibility: "draft" });
    await responseSent();

    expect(again.status).toBe(200);
    expect(emails()).toEqual([]);
  });
});

describe("a draft that is posted", () => {
  const draftBy = (section: { id: string; buildingId: string }, unitId: string) =>
    createPost(section, { unitId, title: NOISE.title, body: NOISE.content, visibility: "draft" });

  it("is emailed, once the response is sent, as a new post open to the building is", async () => {
    const { section, author } = await world();
    const draft = await draftBy(section, author.id);
    await signInAsUnit(author);

    const response = await routes.saveDraft(draft.id, { ...NOISE, sectionId: section.id, visibility: "building" });

    expect(response.status).toBe(200);
    expect(emails()).toEqual([]);
    await responseSent();
    expect(recipients()).toEqual(["mgmt@example.test", "named@example.test", "other@example.test", "rep@example.test"]);
    expect(linksIn(emailTo("other@example.test").html)).toContain(`${SITE}/post/${draft.id}`);
  });

  it("to named units is emailed to those units only", async () => {
    const { section, author, named } = await world();
    const draft = await draftBy(section, author.id);
    await signInAsUnit(author);

    await routes.saveDraft(draft.id, { ...NOISE, sectionId: section.id, visibility: "units", recipientUnitIds: [named.id] });
    await responseSent();

    expect(recipients()).toEqual(["named@example.test"]);
  });

  it("is posted and announced once when two requests post it at the same moment", async () => {
    const { section, author } = await world();
    const draft = await draftBy(section, author.id);
    await signInAsUnit(author);
    const post = () => routes.saveDraft(draft.id, { ...NOISE, sectionId: section.id, visibility: "building" });

    const statuses = (await Promise.all([post(), post()])).map((response) => response.status).sort();
    await responseSent();

    expect(statuses).toEqual([200, 409]);
    expect(recipients()).toEqual(["mgmt@example.test", "named@example.test", "other@example.test", "rep@example.test"]);
  });
});

describe("a comment on a post to named units", () => {
  it("by a named unit is emailed to the unit that wrote the post, and to nobody else", async () => {
    const { section, author, named, other } = await world();
    const post = await createPost(section, { unitId: author.id, title: NOISE.title, visibility: "units", recipients: { create: [{ unitId: named.id }, { unitId: other.id }] } });
    await signInAsUnit(named);

    const response = await routes.createComment({ postId: post.id, content: "We hear it too." });
    await responseSent();

    expect(response.status).toBe(200);
    expect(recipients()).toEqual(["author@example.test"]);
    expect(emailTo("author@example.test").subject).toBe('Unit 4C commented on "Noise through our shared wall"');
  });

  it("cannot be written, or emailed about, by the tenant rep", async () => {
    const { section, author, named, tenantRep } = await world();
    const post = await createPost(section, { unitId: author.id, visibility: "units", recipients: { create: [{ unitId: named.id }] } });
    await signInAsAdmin(tenantRep);

    const response = await routes.createComment({ postId: post.id, content: "Can I help?" });
    await responseSent();

    expect(response.status).toBe(404);
    expect(emails()).toEqual([]);
  });
});

describe("the weekly digest", () => {
  /** The titles each address was sent, read from the digest emails themselves. */
  const digests = () =>
    Object.fromEntries(
      emails().map((email) => [email.to, ["Hallway light is out", "Rent strike meeting", NOISE.title, "Not ready to post"].filter((title) => email.html.includes(title))]),
    );

  it("holds, for each admin, the posts of the week at the levels that admin may see", async () => {
    const { section, author, named } = await world();
    await createPost(section, { unitId: author.id, title: "Hallway light is out" });
    await createPost(section, { unitId: author.id, title: "Rent strike meeting", visibility: "admin_only" });
    await createPost(section, { unitId: author.id, title: NOISE.title, visibility: "units", recipients: { create: [{ unitId: named.id }] } });
    await createPost(section, { unitId: author.id, title: "Not ready to post", visibility: "draft" });

    const response = await routes.sendDigest();

    expect(await response.json()).toEqual({ sent: 2 });
    expect(digests()).toEqual({
      "rep@example.test": ["Hallway light is out", "Rent strike meeting"],
      "mgmt@example.test": ["Hallway light is out"],
    });
    // The count in the subject is of the same posts: it does not give the others away.
    expect(emailTo("rep@example.test").subject).toBe("Weekly Digest — Test Building (2 posts)");
    expect(emailTo("mgmt@example.test").subject).toBe("Weekly Digest — Test Building (1 posts)");
  });

  it("holds a draft from the week it is posted in, however long ago it was first saved", async () => {
    const { section, author } = await world();
    const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    // The unit has had its door code for longer than that: a draft is its account's.
    await prisma.unit.update({ where: { id: author.id }, data: { qrTokenCreatedAt: new Date(lastMonth.getTime() - 1) } });
    const draft = await createPost(section, { unitId: author.id, title: "Not ready to post", body: "Soon.", visibility: "draft", createdAt: lastMonth });
    await signInAsUnit(author);

    await routes.sendDigest();
    expect(digests()).toEqual({ "rep@example.test": [], "mgmt@example.test": [] });
    send.mockClear();
    sendBatch.mockClear();

    await routes.saveDraft(draft.id, { title: "Not ready to post", content: "Now.", sectionId: section.id, visibility: "building" });
    await routes.sendDigest();

    expect(digests()).toEqual({ "rep@example.test": ["Not ready to post"], "mgmt@example.test": ["Not ready to post"] });
  });
});

// ─── B6: a tenant-only section ───────────────────────────────────────────────

describe("a post in a tenant-only section", () => {
  const VOTE = { title: "Strike vote on Thursday", content: "In 3B, at seven." };

  /** The world above with a tenant-only section, and a second management rep who asked for that section alone. */
  async function worldWithTenantOnlySection() {
    const w = await world();
    const closed = await createSection(w.building.id, { name: "Rent strike plans", tenantOnly: true, hasIssueTracking: true });
    // As it would be left by a management rep who chose the section before it was closed.
    await createAdmin("mgmt_rep", w.building.id, { email: "mgmt-two@example.test", autoForwardPosts: true, autoForwardSections: [closed.id], notifyDigest: true });
    return { ...w, closed };
  }

  it("is emailed to the units and forwarded to the tenant rep, and reaches no management rep", async () => {
    const { closed, author } = await worldWithTenantOnlySection();
    await signInAsUnit(author);

    await routes.createPost({ ...VOTE, sectionId: closed.id });
    await responseSent();

    // One management rep forwards every section, the other asked for this one by its id.
    expect(recipients()).toEqual(["named@example.test", "other@example.test", "rep@example.test"]);
    for (const email of emails()) expect(email.to).not.toMatch(/mgmt/);
  });

  it("is forwarded to no management rep when the tenant rep posts it as a bulletin", async () => {
    const { closed, tenantRep } = await worldWithTenantOnlySection();
    await signInAsAdmin(tenantRep);

    const response = await routes.createBulletin({ ...VOTE, sectionId: closed.id });
    await responseSent();

    expect(response.status).toBe(200);
    expect(recipients()).toEqual(["author@example.test", "named@example.test", "other@example.test"]);
  });

  it("is in the tenant rep's weekly digest, and in no management rep's, by title, by section or by count", async () => {
    const { section, closed, author } = await worldWithTenantOnlySection();
    await createPost(section, { unitId: author.id, title: "Hallway light is out" });
    await createPost(closed, { unitId: author.id, title: VOTE.title });

    await routes.sendDigest();

    expect(emailTo("rep@example.test").html).toContain(VOTE.title);
    expect(emailTo("rep@example.test").subject).toBe("Weekly Digest — Test Building (2 posts)");
    for (const address of ["mgmt@example.test", "mgmt-two@example.test"]) {
      const digest = emailTo(address);
      expect(digest.subject).toBe("Weekly Digest — Test Building (1 posts)");
      expect(digest.html).toContain("Hallway light is out");
      expect(digest.html).not.toContain(VOTE.title);
      expect(digest.html).not.toContain("Rent strike plans");
    }
  });

  it("stops reaching a management rep from the moment its section is made tenant-only", async () => {
    const { section, author, tenantRep } = await worldWithTenantOnlySection();
    await signInAsUnit(author);
    await routes.createPost({ ...VOTE, title: "Before", sectionId: section.id });
    await responseSent();
    expect(recipients()).toContain("mgmt@example.test");
    send.mockClear();
    sendBatch.mockClear();

    await signInAsAdmin(tenantRep);
    expect((await routes.updateSection({ id: section.id, tenantOnly: true })).status).toBe(200);
    await signInAsUnit(author);
    await routes.createPost({ ...VOTE, title: "After", sectionId: section.id });
    await responseSent();
    await routes.sendDigest();

    // The posts, and the digests of the week, both of which now leave the section out.
    expect(recipients()).toEqual(["mgmt-two@example.test", "mgmt@example.test", "named@example.test", "other@example.test", "rep@example.test", "rep@example.test"]);
    for (const email of emails().filter((sent) => sent.to.includes("mgmt"))) {
      expect(email.subject).toBe("Weekly Digest — Test Building (0 posts)");
      expect(email.html).not.toMatch(/Before|After|Maintenance/);
    }
  });

  it("still sends its author the email about a comment, from the tenant side", async () => {
    const { closed, author, named } = await worldWithTenantOnlySection();
    const post = await createPost(closed, { unitId: author.id, title: VOTE.title });
    await signInAsUnit(named);

    await routes.createComment({ postId: post.id, content: "We are in." });
    await responseSent();

    expect(recipients()).toEqual(["author@example.test"]);
  });
});
