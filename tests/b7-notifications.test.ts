import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { createAdmin, createAdminWithRole, createBuilding, createPost, createRole, createSection, createUnit, giveRole } from "./helpers/factories";
import { acceptEmail, sentEmails } from "./helpers/outbox";
import { apiRequest } from "./helpers/request";
import { signInAsUnit } from "./helpers/session";

// No email leaves the machine: the Resend client is replaced by these two.
const { send, sendBatch, afterTasks } = vi.hoisted(() => ({ send: vi.fn(), sendBatch: vi.fn(), afterTasks: [] as (() => unknown)[] }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send: sendBatch };
  },
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => void afterTasks.push(task),
}));

async function responseSent() {
  for (const task of afterTasks.splice(0)) await task();
}

// Forwarded posts and the weekly digest are settings an admin has in a building, and what
// is sent is what the role it has in that building may read. An account with a role in two
// buildings is sent each building's own, and nothing of one because of what it is in the other.

const SECRET = "the-cron-secret-of-this-test";
let createPostRoute: (body: unknown) => Promise<Response>;
let weeklyDigest: () => Promise<Response>;

beforeAll(async () => {
  // @/lib/email reads RESEND_API_KEY when it is first loaded.
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.resetModules();
  const posts = await import("@/app/api/posts/route");
  const digest = await import("@/app/api/cron/weekly-digest/route");
  createPostRoute = (body) => posts.POST(apiRequest("/api/posts", { body }));
  weeklyDigest = () => digest.GET(apiRequest("/api/cron/weekly-digest", { headers: { authorization: `Bearer ${SECRET}` } }));
});

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  acceptEmail(send, sendBatch);
  afterTasks.length = 0;
});

const ON = { autoForwardPosts: true, notifyDigest: true };

/** Two buildings, each with a section management may read and a tenant-only one, and a unit that posts. */
async function scene() {
  const building = async (name: string) => {
    const created = await createBuilding({ name });
    return {
      ...created,
      open: await createSection(created.id, { name: `${name} issues`, slug: "issues", hasIssueTracking: true }),
      closed: await createSection(created.id, { name: `${name} organizing`, slug: "organizing", tenantOnly: true }),
      unit: await createUnit(created.id),
    };
  };
  return { home: await building("Home House"), away: await building("Away Towers") };
}

type Building = Awaited<ReturnType<typeof scene>>["home"];

/** A unit of `building` writes three posts: for the whole building, in the tenant-only section, and for the tenant rep only. */
async function postThree(building: Building) {
  await signInAsUnit(building.unit);
  for (const [title, sectionId, visibility] of [
    [`${building.name}: open`, building.open.id, "building"],
    [`${building.name}: tenant-only`, building.closed.id, "building"],
    [`${building.name}: for the rep`, building.open.id, "admin_only"],
  ]) {
    expect((await createPostRoute({ title, content: "Text", sectionId, visibility })).status).toBe(200);
  }
  await responseSent();
}

/** The titles forwarded to `address`, sorted. */
const forwardedTo = (address: string) =>
  sentEmails(send, sendBatch)
    .filter((email) => email.to === address && email.subject.startsWith("[Auto-Forward]"))
    .map((email) => email.subject.replace(/^\[Auto-Forward\] New post in [^:]*: /, ""))
    .sort();

describe("forwarded posts, for an account with a role in two buildings", () => {
  it("are sent for the building where it turned them on, and not for the other", async () => {
    const s = await scene();
    const organizer = await createAdmin("tenant_rep", s.home.id, { email: "organizer@example.test", ...ON });
    await giveRole(organizer, s.away.id, "mgmt_rep");

    await postThree(s.home);
    await postThree(s.away);

    expect(forwardedTo("organizer@example.test")).toEqual(["Home House: for the rep", "Home House: open", "Home House: tenant-only"]);
  });

  it("are what its role in that building may read: a management rep there is forwarded no more because it is a tenant rep elsewhere", async () => {
    const s = await scene();
    const organizer = await createAdmin("tenant_rep", s.home.id, { email: "organizer@example.test" });
    await giveRole(organizer, s.away.id, "mgmt_rep", ON);

    await postThree(s.home);
    await postThree(s.away);

    expect(forwardedTo("organizer@example.test")).toEqual(["Away Towers: open"]);
  });

  it("stop for a building when the role there is taken away", async () => {
    const s = await scene();
    const organizer = await createAdmin("tenant_rep", s.home.id, { email: "organizer@example.test", ...ON });
    await giveRole(organizer, s.away.id, "mgmt_rep", ON);
    await prisma.adminMembership.deleteMany({ where: { adminId: organizer.id, buildingId: s.home.id } });

    await postThree(s.home);
    await postThree(s.away);

    expect(forwardedTo("organizer@example.test")).toEqual(["Away Towers: open"]);
  });
});

describe("forwarded posts, for a role a system admin defined", () => {
  it.each([
    ["on the tenant side that does not read the posts for the tenant rep", { side: "tenant", permissions: ["comment"] }, ["Home House: open", "Home House: tenant-only"]],
    ["on the tenant side that does", { side: "tenant", permissions: ["read_rep_posts"] }, ["Home House: for the rep", "Home House: open", "Home House: tenant-only"]],
    ["on the management side", { side: "management", permissions: ["comment"] }, ["Home House: open"]],
    ["on the management side that holds nothing", { side: "management", permissions: [] }, ["Home House: open"]],
  ] as const)("%s are the posts that role may open", async (_, role, expected) => {
    const s = await scene();
    const holder = await createAdminWithRole(await createRole(role), s.home.id, { email: "holder@example.test" });
    await prisma.adminMembership.updateMany({ where: { adminId: holder.id }, data: ON });

    await postThree(s.home);

    expect(forwardedTo("holder@example.test")).toEqual(expected);
  });
});

describe("the weekly digest, for an account with a role in two buildings", () => {
  const digests = () =>
    sentEmails(send, sendBatch)
      .filter((email) => email.subject.startsWith("Weekly Digest"))
      .map((email) => ({ to: email.to, subject: email.subject, html: email.html }));

  it("is one digest for each building it asked in, each with what its role there may read", async () => {
    const s = await scene();
    const organizer = await createAdmin("tenant_rep", s.home.id, { email: "organizer@example.test", ...ON });
    await giveRole(organizer, s.away.id, "mgmt_rep", ON);
    for (const building of [s.home, s.away]) {
      await createPost(building.open, { unitId: building.unit.id, title: `${building.name}: open` });
      await createPost(building.closed, { unitId: building.unit.id, title: `${building.name}: tenant-only` });
      await createPost(building.open, { unitId: building.unit.id, title: `${building.name}: for the rep`, visibility: "admin_only" });
    }

    const response = await weeklyDigest();

    expect(await response.json()).toEqual({ sent: 2 });
    const sent = digests();
    expect(sent.map((digest) => [digest.to, digest.subject]).sort()).toEqual([
      ["organizer@example.test", "Weekly Digest — Away Towers (1 posts)"],
      ["organizer@example.test", "Weekly Digest — Home House (3 posts)"],
    ]);
    const of = (name: string) => sent.find((digest) => digest.subject.includes(name))!.html;
    // The tenant rep's digest of one building, the management rep's of the other: nothing crosses.
    for (const title of ["Home House: open", "Home House: tenant-only", "Home House: for the rep"]) expect(of("Home House")).toContain(title);
    expect(of("Home House")).not.toContain("Away Towers:");
    expect(of("Away Towers")).toContain("Away Towers: open");
    for (const hidden of ["Away Towers: tenant-only", "Away Towers: for the rep", "Home House"]) expect(of("Away Towers")).not.toContain(hidden);
  });

  it("is sent for the buildings it asked in only, and to no system admin", async () => {
    const s = await scene();
    const organizer = await createAdmin("tenant_rep", s.home.id, { email: "organizer@example.test" });
    await giveRole(organizer, s.away.id, "mgmt_rep", { notifyDigest: true });
    await createAdmin("system_admin", null, { email: "system@example.test", notifyDigest: true });
    await createPost(s.home.open, { unitId: s.home.unit.id });
    await createPost(s.away.open, { unitId: s.away.unit.id });

    await weeklyDigest();

    expect(digests().map((digest) => [digest.to, digest.subject])).toEqual([["organizer@example.test", "Weekly Digest — Away Towers (1 posts)"]]);
  });
});
