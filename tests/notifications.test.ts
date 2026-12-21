import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { acceptEmail, linksIn, REFUSED, sentEmails } from "./helpers/outbox";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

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
// responseSent() runs it, so these tests also show that a route sends nothing before it answers.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => void afterTasks.push(task),
}));

async function responseSent() {
  for (const task of afterTasks.splice(0)) await task();
}

/** @/lib/email reads RESEND_API_KEY when it is first loaded, so the routes are loaded after the key is set. */
async function loadRoutes(resendKey = "test-key") {
  vi.stubEnv("RESEND_API_KEY", resendKey);
  vi.resetModules();
  const [posts, comments, post, moderate, bulletin, settings] = await Promise.all([
    import("@/app/api/posts/route"),
    import("@/app/api/comments/route"),
    import("@/app/api/admin/posts/[id]/route"),
    import("@/app/api/admin/posts/[id]/moderate/route"),
    import("@/app/api/admin/bulletin/route"),
    import("@/app/api/admin/notification-settings/route"),
  ]);
  const withId = (id: string) => ({ params: Promise.resolve({ id }) });
  return {
    createPost: (body: unknown) => posts.POST(apiRequest("/api/posts", { body })),
    createComment: (body: unknown) => comments.POST(apiRequest("/api/comments", { body })),
    updatePost: (id: string, body: unknown) => post.PATCH(apiRequest(`/api/admin/posts/${id}`, { method: "PATCH", body }), withId(id)),
    moderatePost: (id: string, body: unknown) =>
      moderate.PATCH(apiRequest(`/api/admin/posts/${id}/moderate`, { method: "PATCH", body }), withId(id)),
    createBulletin: (body: unknown) => bulletin.POST(apiRequest("/api/admin/bulletin", { body })),
    saveSettings: (body: unknown) => settings.PATCH(apiRequest("/api/admin/notification-settings", { method: "PATCH", body })),
  };
}

const SITE = "https://tenants.example.test";

let routes: Awaited<ReturnType<typeof loadRoutes>>;
beforeAll(async () => {
  routes = await loadRoutes();
});

beforeEach(() => {
  afterTasks.length = 0;
  acceptEmail(send, sendBatch);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
});

/** A building with an author, a neighbor who has every notification on, a tenant rep and a management rep. */
async function world() {
  const building = await createBuilding();
  const section = await createSection(building.id, { name: "Maintenance", hasIssueTracking: true });
  const author = await createUnit(building.id, { label: "3B", email: "author@example.test" });
  const neighbor = await createUnit(building.id, { label: "4C", email: "neighbor@example.test" });
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: "rep@example.test" });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: "mgmt@example.test" });
  return { building, section, author, neighbor, tenantRep, mgmtRep };
}

const emails = () => sentEmails(send, sendBatch);
const recipients = () => emails().map((email) => email.to).sort();
const emailTo = (address: string) => {
  const found = emails().filter((email) => email.to === address);
  expect(found).toHaveLength(1);
  return found[0];
};

const LEAK = { title: "Leak under the sink", content: "Water is coming through the ceiling of 2B." };

describe("a new post", () => {
  it("is emailed, once the response is sent, to the registered units that asked for new posts", async () => {
    const { building, section, author } = await world();
    await createUnit(building.id, { email: "quiet@example.test", notifyNewPosts: false });
    await createUnit(building.id, { email: null });
    await createUnit(building.id, { email: "unregistered@example.test", isRegistered: false });
    await createUnit(building.id, { email: "not an address" });
    await createUnit((await createBuilding()).id, { email: "elsewhere@example.test" });
    await signInAsUnit(author);

    const response = await routes.createPost({ ...LEAK, sectionId: section.id });

    expect(response.status).toBe(200);
    expect(emails()).toEqual([]);
    await responseSent();
    // Not the author, whose post it is; not anyone in another building.
    expect(recipients()).toEqual(["neighbor@example.test"]);
  });

  it("goes to each recipient in an email of their own, so no tenant sees another's address", async () => {
    const { building, section, author } = await world();
    await createUnit(building.id, { email: "second@example.test" });
    await createUnit(building.id, { email: "third@example.test" });
    await signInAsUnit(author);

    await routes.createPost({ ...LEAK, sectionId: section.id });
    await responseSent();

    expect(recipients()).toEqual(["neighbor@example.test", "second@example.test", "third@example.test"]);
    // One call to Resend for all of them.
    expect(send.mock.calls.length + sendBatch.mock.calls.length).toBe(1);
    for (const email of emails()) {
      expect(email.html).not.toMatch(/second@|third@|neighbor@|author@/);
    }
  });

  it("says who posted, where and under what title, links to the post on this site, and leaves the body out", async () => {
    const { section, author } = await world();
    await signInAsUnit(author);

    const { id } = await (await routes.createPost({ ...LEAK, sectionId: section.id })).json();
    await responseSent();

    const email = emailTo("neighbor@example.test");
    expect(email.subject).toContain("Leak under the sink");
    expect(email.html).toContain("Unit 3B");
    expect(email.html).toContain("Maintenance");
    expect(email.html).toContain("Leak under the sink");
    expect(email.html).not.toContain("Water is coming through");
    expect(linksIn(email.html)).toContain(`${SITE}/post/${id}`);
    for (const link of linksIn(email.html)) expect(link.startsWith(`${SITE}/`)).toBe(true);
  });

  it("is mentioned to nobody who cannot see it when it is private", async () => {
    const { building, section, author, tenantRep, mgmtRep } = await world();
    await prisma.adminMembership.updateMany({ where: { adminId: { in: [tenantRep.id, mgmtRep.id] } }, data: { autoForwardPosts: true } });
    await createAdmin("mgmt_rep", building.id, { autoForwardPosts: true, autoForwardSections: [section.id] });
    await signInAsUnit(author);

    await routes.createPost({ title: "Rent strike meeting", content: "Thursday, 7pm, in 3B.", sectionId: section.id, visibility: "admin_only" });
    await responseSent();

    // The neighbor has every notification on and both management reps forward everything.
    expect(recipients()).toEqual(["rep@example.test"]);
  });

  it("is forwarded to the admins of the building who asked, in the sections they chose", async () => {
    const { building, section, author, neighbor, tenantRep, mgmtRep } = await world();
    const otherSection = await createSection(building.id);
    await prisma.unit.update({ where: { id: neighbor.id }, data: { notifyNewPosts: false } });
    await prisma.adminMembership.updateMany({ where: { adminId: { in: [tenantRep.id, mgmtRep.id] } }, data: { autoForwardPosts: true } });
    await createAdmin("tenant_rep", building.id, { email: "this-section@example.test", autoForwardPosts: true, autoForwardSections: [section.id] });
    await createAdmin("tenant_rep", building.id, { email: "other-section@example.test", autoForwardPosts: true, autoForwardSections: [otherSection.id] });
    await createAdmin("tenant_rep", building.id, { email: "not-asked@example.test", autoForwardSections: [section.id] });
    await createAdmin("system_admin", null, { email: "system@example.test", autoForwardPosts: true });
    await createAdmin("tenant_rep", (await createBuilding()).id, { email: "elsewhere@example.test", autoForwardPosts: true });
    await signInAsUnit(author);

    const { id } = await (await routes.createPost({ ...LEAK, sectionId: section.id })).json();
    await responseSent();

    expect(recipients()).toEqual(["mgmt@example.test", "rep@example.test", "this-section@example.test"]);
    const forward = emailTo("mgmt@example.test");
    expect(forward.subject).toBe("[Auto-Forward] New post in Maintenance: Leak under the sink");
    expect(forward.html).not.toContain("Water is coming through");
    expect(linksIn(forward.html)).toContain(`${SITE}/post/${id}`);
    for (const link of linksIn(forward.html)) expect(link.startsWith(`${SITE}/`)).toBe(true);
  });

  it("is a bulletin when an admin writes it: sent to the units that asked for bulletins, and not back to its author", async () => {
    const { building, section, neighbor, tenantRep, mgmtRep } = await world();
    await prisma.unit.update({ where: { id: neighbor.id }, data: { notifyBulletins: false } });
    await createUnit(building.id, { email: "bulletins-only@example.test", notifyNewPosts: false });
    await prisma.adminMembership.updateMany({ where: { adminId: { in: [tenantRep.id, mgmtRep.id] } }, data: { autoForwardPosts: true } });
    await signInAsAdmin(tenantRep);

    await routes.createPost({ title: "Boiler inspection", content: "Tuesday at 10am.", sectionId: section.id });
    await responseSent();

    expect(recipients()).toEqual(["author@example.test", "bulletins-only@example.test", "mgmt@example.test"]);
    expect(emailTo("author@example.test").html).toContain("Tenant Rep");
  });
});

describe("a bulletin", () => {
  it("is emailed to the registered units that asked for bulletins, with its title and a link", async () => {
    const { building, section, neighbor, tenantRep } = await world();
    await prisma.unit.update({ where: { id: neighbor.id }, data: { notifyBulletins: false } });
    await createUnit(building.id, { email: "bulletins-only@example.test", notifyNewPosts: false });
    await createUnit(building.id, { email: "unregistered@example.test", isRegistered: false });
    await createUnit((await createBuilding()).id, { email: "elsewhere@example.test" });
    await signInAsAdmin(tenantRep);

    const response = await routes.createBulletin({ title: "Boiler inspection", content: "Tuesday at 10am.", sectionId: section.id });

    expect(emails()).toEqual([]);
    await responseSent();
    const { id } = await response.json();
    expect(recipients()).toEqual(["author@example.test", "bulletins-only@example.test"]);
    const email = emailTo("author@example.test");
    expect(email.subject).toContain("Boiler inspection");
    expect(email.html).toContain("Tenant Rep");
    expect(email.html).toContain("Boiler inspection");
    expect(email.html).not.toContain("Tuesday at 10am");
    expect(linksIn(email.html)).toContain(`${SITE}/post/${id}`);
  });

  it("is forwarded to the other admins who asked, a management rep included: a bulletin is public", async () => {
    const { section, tenantRep, mgmtRep } = await world();
    await prisma.unit.updateMany({ data: { notifyBulletins: false } });
    await prisma.adminMembership.updateMany({ where: { adminId: { in: [tenantRep.id, mgmtRep.id] } }, data: { autoForwardPosts: true } });
    await signInAsAdmin(tenantRep);

    await routes.createBulletin({ title: "Boiler inspection", content: "Tuesday at 10am.", sectionId: section.id });
    await responseSent();

    expect(recipients()).toEqual(["mgmt@example.test"]);
  });
});

describe("a comment", () => {
  it("is emailed to the unit that wrote the post, and to nobody else", async () => {
    const { building, section, author, neighbor } = await world();
    await createUnit(building.id, { email: "third@example.test" });
    const post = await createPost(section, { unitId: author.id, title: "Leak under the sink" });
    await signInAsUnit(neighbor);

    const response = await routes.createComment({ postId: post.id, content: "Same in my kitchen since Friday." });

    expect(response.status).toBe(200);
    expect(emails()).toEqual([]);
    await responseSent();
    expect(recipients()).toEqual(["author@example.test"]);
    const email = emailTo("author@example.test");
    expect(email.subject).toBe('Unit 4C commented on "Leak under the sink"');
    expect(email.html).toContain("Unit 4C");
    expect(email.html).not.toContain("Same in my kitchen");
    expect(linksIn(email.html)).toContain(`${SITE}/post/${post.id}`);
    for (const link of linksIn(email.html)) expect(link.startsWith(`${SITE}/`)).toBe(true);
  });

  it.each([
    ["turned comment emails off", { notifyComments: false }],
    ["has no address", { email: null }],
    ["is no longer registered", { isRegistered: false }],
  ])("is not emailed to an author who %s", async (_, change) => {
    const { section, author, neighbor } = await world();
    await prisma.unit.update({ where: { id: author.id }, data: change });
    const post = await createPost(section, { unitId: author.id });
    await signInAsUnit(neighbor);

    await routes.createComment({ postId: post.id, content: "Same here." });
    await responseSent();

    expect(emails()).toEqual([]);
  });

  it("is not emailed to its own writer", async () => {
    const { section, author } = await world();
    const post = await createPost(section, { unitId: author.id });
    await signInAsUnit(author);

    await routes.createComment({ postId: post.id, content: "Still leaking." });
    await responseSent();

    expect(emails()).toEqual([]);
  });

  it("by the tenant rep on a private post reaches the post's author, and only them", async () => {
    const { section, author, tenantRep, mgmtRep } = await world();
    await prisma.adminMembership.updateMany({ where: { adminId: mgmtRep.id }, data: { autoForwardPosts: true } });
    const post = await createPost(section, { unitId: author.id, title: "Rent strike meeting", visibility: "admin_only" });
    await signInAsAdmin(tenantRep);

    await routes.createComment({ postId: post.id, content: "I will be there." });
    await responseSent();

    expect(recipients()).toEqual(["author@example.test"]);
    expect(emailTo("author@example.test").subject).toBe('Tenant Rep commented on "Rent strike meeting"');
  });

  it("by a management rep says so", async () => {
    const { section, author, mgmtRep } = await world();
    const post = await createPost(section, { unitId: author.id, title: "Leak under the sink" });
    await signInAsAdmin(mgmtRep);

    await routes.createComment({ postId: post.id, content: "A plumber is booked." });
    await responseSent();

    expect(emailTo("author@example.test").subject).toBe('Management Rep commented on "Leak under the sink"');
  });

  it("on an admin's post is emailed to nobody", async () => {
    const { section, neighbor, tenantRep } = await world();
    const post = await createPost(section, { adminId: tenantRep.id });
    await signInAsUnit(neighbor);

    await routes.createComment({ postId: post.id, content: "Thanks." });
    await responseSent();

    expect(emails()).toEqual([]);
  });
});

describe.each([
  ["PATCH /api/admin/posts/[id]", (id: string, status: string) => routes.updatePost(id, { status })],
  ["PATCH /api/admin/posts/[id]/moderate", (id: string, status: string) => routes.moderatePost(id, { action: "status", value: status })],
])("a status change through %s", (_, changeStatus) => {
  it("is emailed to the unit that reported the issue, with the old and new status and a link", async () => {
    const { section, author, tenantRep } = await world();
    const post = await createPost(section, { unitId: author.id, title: "Leak under the sink", status: "reported" });
    await signInAsAdmin(tenantRep);

    const response = await changeStatus(post.id, "acknowledged");

    expect(response.status).toBe(200);
    expect(emails()).toEqual([]);
    await responseSent();
    expect(recipients()).toEqual(["author@example.test"]);
    const email = emailTo("author@example.test");
    expect(email.subject).toBe('Status updated: "Leak under the sink" is now acknowledged');
    expect(email.html).toContain("reported");
    expect(email.html).toContain("acknowledged");
    expect(linksIn(email.html)).toContain(`${SITE}/post/${post.id}`);
    for (const link of linksIn(email.html)) expect(link.startsWith(`${SITE}/`)).toBe(true);
  });

  it("of a private post still reaches its author, from a system admin who has entered the building", async () => {
    const { building, section, author, mgmtRep } = await world();
    await prisma.adminMembership.updateMany({ where: { adminId: mgmtRep.id }, data: { autoForwardPosts: true } });
    const post = await createPost(section, { unitId: author.id, status: "reported", visibility: "admin_only" });
    await signInAsAdmin(await createAdmin("system_admin", null), building.id);

    await changeStatus(post.id, "fixed");
    await responseSent();

    expect(recipients()).toEqual(["author@example.test"]);
  });

  it.each([
    ["turned status emails off", { notifyStatusChange: false }],
    ["has no address", { email: null }],
    ["is no longer registered", { isRegistered: false }],
  ])("is not emailed to an author who %s", async (_, change) => {
    const { section, author, tenantRep } = await world();
    await prisma.unit.update({ where: { id: author.id }, data: change });
    const post = await createPost(section, { unitId: author.id, status: "reported" });
    await signInAsAdmin(tenantRep);

    await changeStatus(post.id, "acknowledged");
    await responseSent();

    expect(emails()).toEqual([]);
  });

  it("is not emailed when the status is the one the post already had", async () => {
    const { section, author, tenantRep } = await world();
    const post = await createPost(section, { unitId: author.id, status: "reported" });
    await signInAsAdmin(tenantRep);

    await changeStatus(post.id, "reported");
    await responseSent();

    expect(emails()).toEqual([]);
  });

  it("of an admin's post is emailed to nobody", async () => {
    const { section, tenantRep } = await world();
    const post = await createPost(section, { adminId: tenantRep.id });
    await signInAsAdmin(tenantRep);

    await changeStatus(post.id, "fixed");
    await responseSent();

    expect(emails()).toEqual([]);
  });

  it("is refused for a management rep, and nothing is sent", async () => {
    const { section, author, mgmtRep } = await world();
    const post = await createPost(section, { unitId: author.id, status: "reported" });
    await signInAsAdmin(mgmtRep);

    const response = await changeStatus(post.id, "fixed");
    await responseSent();

    expect(response.status).toBe(403);
    expect(emails()).toEqual([]);
  });
});

describe("pinning a post", () => {
  it("is emailed to nobody", async () => {
    const { section, author, tenantRep } = await world();
    const post = await createPost(section, { unitId: author.id, status: "reported" });
    await signInAsAdmin(tenantRep);

    await routes.updatePost(post.id, { isPinned: true });
    await routes.moderatePost(post.id, { action: "unpin" });
    await responseSent();

    expect(emails()).toEqual([]);
  });
});

describe("a management rep who turns forwarding on", () => {
  it("is sent the public posts of its building, and nothing about a private one", async () => {
    const { section, author, neighbor, mgmtRep } = await world();
    await prisma.unit.update({ where: { id: neighbor.id }, data: { notifyNewPosts: false } });
    await signInAsAdmin(mgmtRep);
    expect((await routes.saveSettings({ autoForwardPosts: true })).status).toBe(200);
    await signInAsUnit(author);

    await routes.createPost({ title: "Rent strike meeting", content: "Thursday, 7pm.", sectionId: section.id, visibility: "admin_only" });
    await responseSent();
    expect(emails()).toEqual([]);

    await routes.createPost({ ...LEAK, sectionId: section.id });
    await responseSent();
    expect(recipients()).toEqual(["mgmt@example.test"]);
    expect(emailTo("mgmt@example.test").html).not.toContain("Rent strike");
  });
});

// A tenant rep usually lives in the building: one person, one address, a unit and an admin account.
describe("a tenant rep whose unit has the same address", () => {
  async function repWhoLivesHere() {
    const all = await world();
    // The same address as the rep's admin account. Stored emails are always lowercase.
    const repUnit = await createUnit(all.building.id, { label: "5D", email: "rep@example.test" });
    await prisma.adminMembership.updateMany({ where: { adminId: all.tenantRep.id }, data: { autoForwardPosts: true } });
    await prisma.unit.updateMany({ where: { id: { in: [all.author.id, all.neighbor.id] } }, data: { notifyNewPosts: false, notifyBulletins: false } });
    return { ...all, repUnit };
  }

  it("is not emailed, at either account, about what they did themselves", async () => {
    const { section, tenantRep, repUnit } = await repWhoLivesHere();

    // A bulletin written as the rep would go to the unit; a post written as the unit would be forwarded to the rep.
    await signInAsAdmin(tenantRep);
    await routes.createBulletin({ title: "Boiler inspection", content: "Tuesday at 10am.", sectionId: section.id });
    await signInAsUnit(repUnit);
    const { id } = await (await routes.createPost({ ...LEAK, sectionId: section.id })).json();
    // The rep comments on the unit's post, and changes its status.
    await signInAsAdmin(tenantRep);
    await routes.createComment({ postId: id, content: "Noted." });
    await routes.updatePost(id, { status: "acknowledged" });
    await routes.moderatePost(id, { action: "status", value: "fixed" });
    await responseSent();

    expect(emails()).toEqual([]);
  });

  it("is still emailed about what others do", async () => {
    const { section, author, repUnit } = await repWhoLivesHere();
    const post = await createPost(section, { unitId: repUnit.id, title: "Leak under the sink" });
    await signInAsUnit(author);

    await routes.createComment({ postId: post.id, content: "Same here." });
    await routes.createPost({ title: "Hallway light is out", content: "Third floor.", sectionId: section.id });
    await responseSent();

    // The comment on the unit's post; the new post once, not at both accounts.
    expect(emails().map((email) => `${email.to}: ${email.subject}`).sort()).toEqual([
      "rep@example.test: New post in Maintenance: Hallway light is out",
      'rep@example.test: Unit 3B commented on "Leak under the sink"',
    ]);
  });
});

describe("when Resend does not take the email", () => {
  it.each([
    ["refuses it", () => sendBatch.mockResolvedValue(REFUSED)],
    ["cannot be reached", () => sendBatch.mockRejectedValue(new Error("network down"))],
  ])("the post is still created when Resend %s", async (_, fail) => {
    const { building, section, author } = await world();
    await createUnit(building.id, { email: "second@example.test" });
    await signInAsUnit(author);
    fail();

    const response = await routes.createPost({ ...LEAK, sectionId: section.id });
    await responseSent();

    expect(response.status).toBe(200);
    expect(sendBatch).toHaveBeenCalledTimes(1);
    expect(await prisma.post.count()).toBe(1);
  });
});

describe("without RESEND_API_KEY", () => {
  it("nothing is sent for a post, a bulletin, a comment or a status change", async () => {
    const unconfigured = await loadRoutes("");
    const { section, author, neighbor, tenantRep } = await world();
    await prisma.adminMembership.updateMany({ where: { adminId: tenantRep.id }, data: { autoForwardPosts: true } });

    await signInAsUnit(author);
    const created = await unconfigured.createPost({ ...LEAK, sectionId: section.id });
    const { id } = await created.json();
    await signInAsUnit(neighbor);
    const commented = await unconfigured.createComment({ postId: id, content: "Same here." });
    await signInAsAdmin(tenantRep);
    const changed = await unconfigured.updatePost(id, { status: "fixed" });
    const bulletin = await unconfigured.createBulletin({ title: "Boiler inspection", content: "Tuesday.", sectionId: section.id });
    await responseSent();

    expect([created.status, commented.status, changed.status, bulletin.status]).toEqual([200, 200, 200, 200]);
    expect(emails()).toEqual([]);
  });
});
