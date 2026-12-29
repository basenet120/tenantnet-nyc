import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cheapPasswordHashing } from "./helpers/accounts";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { acceptEmail, sentEmails } from "./helpers/outbox";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

// A rotated door code, in email. Nobody is told of a post, not even that it exists, unless
// they could open it on the site, and after a rotation the household that registers a unit
// next can no longer open what the last one kept to itself. What each viewer is shown on
// the site is in a8-rotation.test.ts.

cheapPasswordHashing();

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
  const [posts, comments, adminPost, digest, rotation, registration] = await Promise.all([
    import("@/app/api/posts/route"),
    import("@/app/api/comments/route"),
    import("@/app/api/admin/posts/[id]/route"),
    import("@/app/api/cron/weekly-digest/route"),
    import("@/app/api/admin/units/[id]/rotate/route"),
    import("@/app/api/register/route"),
  ]);
  const withId = (id: string) => ({ params: Promise.resolve({ id }) });
  return {
    createPost: (body: unknown) => posts.POST(apiRequest("/api/posts", { body })),
    comment: (postId: string) => comments.POST(apiRequest("/api/comments", { body: { postId, content: "Noted, thank you." } })),
    setStatus: (id: string, status: string) => adminPost.PATCH(apiRequest(`/api/admin/posts/${id}`, { method: "PATCH", body: { status } }), withId(id)),
    sendDigest: () => digest.GET(apiRequest("/api/cron/weekly-digest", { headers: { authorization: `Bearer ${SECRET}` } })),
    rotate: (id: string) => rotation.POST(apiRequest(`/api/admin/units/${id}/rotate`, { method: "POST" }), withId(id)),
    register: (body: unknown) => registration.POST(apiRequest("/api/register", { body })),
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

const LAST_HOUSEHOLD = "last-household@example.test";
const NEXT_HOUSEHOLD = "next-household@example.test";
const FRIEND = "friend@example.test";
const REP = "rep@example.test";
const MGMT = "mgmt@example.test";

const TITLES = {
  building: "Hallway light is out",
  admin_only: "Rent strike meeting",
  units: "Noise through our shared wall",
  shared: "Could you water my plants",
};

/**
 * A building in which everyone has asked for every email. Unit 3A wrote a post for the whole
 * building, one for the tenant rep only and one to unit 2B; unit 2B shared one with 3A.
 */
async function world() {
  const building = await createBuilding({ name: "Home House" });
  const section = await createSection(building.id, { name: "Maintenance", hasIssueTracking: true });
  const unit = await createUnit(building.id, { label: "3A", email: LAST_HOUSEHOLD });
  const friend = await createUnit(building.id, { label: "2B", email: FRIEND });
  const everything = { autoForwardPosts: true, notifyDigest: true };
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: REP, ...everything });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: MGMT, ...everything });
  const by3A = { unitId: unit.id, status: "reported" } as const;
  const posts = {
    building: await createPost(section, { ...by3A, title: TITLES.building }),
    admin_only: await createPost(section, { ...by3A, title: TITLES.admin_only, visibility: "admin_only" }),
    units: await createPost(section, { unitId: unit.id, title: TITLES.units, visibility: "units", recipients: { create: [{ unitId: friend.id }] } }),
    shared: await createPost(section, { unitId: friend.id, title: TITLES.shared, visibility: "units", recipients: { create: [{ unitId: unit.id }] } }),
  };
  return { building, section, unit, friend, tenantRep, mgmtRep, posts };
}

type World = Awaited<ReturnType<typeof world>>;

/** The tenant rep rotates 3A's door code, and someone registers the unit again with an address of their own. */
async function rotateAndMoveIn(w: World) {
  await signInAsAdmin(w.tenantRep);
  expect((await routes.rotate(w.unit.id)).status).toBe(200);
  await signInAsUnit(w.unit);
  const registered = await routes.register({ firstName: "Newcomer", email: NEXT_HOUSEHOLD, username: "next_3a", password: "a-new-household" });
  expect(registered.status).toBe(200);
  await responseSent();
  signOut();
  // The welcome email is not what these tests are about.
  send.mockClear();
  sendBatch.mockClear();
}

const recipients = () =>
  sentEmails(send, sendBatch)
    .flatMap((email) => email.to)
    .sort();

describe("a comment or a new status on a post the unit wrote for the tenant rep only", () => {
  it("is emailed to the household that wrote it", async () => {
    const w = await world();
    await signInAsAdmin(w.tenantRep);

    await routes.comment(w.posts.admin_only.id);
    await routes.setStatus(w.posts.admin_only.id, "acknowledged");
    await responseSent();

    expect(recipients()).toEqual([LAST_HOUSEHOLD, LAST_HOUSEHOLD]);
  });

  it("is emailed to nobody once the door code was rotated: the next household cannot open that post", async () => {
    const w = await world();
    await rotateAndMoveIn(w);
    await signInAsAdmin(w.tenantRep);

    await routes.comment(w.posts.admin_only.id);
    await routes.setStatus(w.posts.admin_only.id, "acknowledged");
    await responseSent();

    expect(sentEmails(send, sendBatch)).toEqual([]);
  });

  it("reaches the next household again for a post of its own", async () => {
    const w = await world();
    await rotateAndMoveIn(w);
    const own = await createPost(w.section, { unitId: w.unit.id, title: "The new household's own", visibility: "admin_only", status: "reported" });
    await signInAsAdmin(w.tenantRep);

    await routes.comment(own.id);
    await responseSent();

    expect(recipients()).toEqual([NEXT_HOUSEHOLD]);
    expect(sentEmails(send, sendBatch)[0].html).toContain("The new household&#39;s own");
  });
});

describe("after a unit's door code was rotated", () => {
  it("a comment on the post it sent to a chosen unit is emailed to nobody", async () => {
    const w = await world();
    await rotateAndMoveIn(w);
    await signInAsUnit(w.friend);

    const response = await routes.comment(w.posts.units.id);
    await responseSent();

    // Unit 2B still reads the post and writes under it. The household that wrote it is gone.
    expect(response.status).toBe(200);
    expect(sentEmails(send, sendBatch)).toEqual([]);
  });

  it("a comment on its post for the whole building still goes to the unit: that post is the unit's, as it is for every reader", async () => {
    const w = await world();
    await rotateAndMoveIn(w);
    await signInAsUnit(w.friend);

    await routes.comment(w.posts.building.id);
    await responseSent();

    expect(recipients()).toEqual([NEXT_HOUSEHOLD]);
  });

  it("a new post that names the unit is emailed to the household that lives there now", async () => {
    const w = await world();
    await rotateAndMoveIn(w);
    await signInAsUnit(w.friend);

    await routes.createPost({ title: "Welcome to the building", content: "Knock on 2B.", sectionId: w.section.id, visibility: "units", recipientUnitIds: [w.unit.id] });
    await responseSent();

    expect(recipients()).toEqual([NEXT_HOUSEHOLD]);
  });

  it("nobody is written to at the last household's address", async () => {
    const w = await world();
    await rotateAndMoveIn(w);

    for (const signIn of [() => signInAsAdmin(w.tenantRep), () => signInAsUnit(w.friend)]) {
      await signIn();
      for (const post of Object.values(w.posts)) await routes.comment(post.id);
    }
    await signInAsAdmin(w.tenantRep);
    await routes.setStatus(w.posts.building.id, "fixed");
    await responseSent();

    expect(recipients()).not.toContain(LAST_HOUSEHOLD);
  });

  it("the weekly digest holds for each admin what it held before", async () => {
    const w = await world();
    const digests = async () => {
      send.mockClear();
      sendBatch.mockClear();
      await routes.sendDigest();
      const titlesFor = (address: string) => {
        const [digest] = sentEmails(send, sendBatch).filter((email) => email.to === address);
        return Object.values(TITLES).filter((title) => digest.html.includes(title));
      };
      return { rep: titlesFor(REP), mgmt: titlesFor(MGMT) };
    };
    const before = await digests();

    await rotateAndMoveIn(w);

    expect(before).toEqual({ rep: [TITLES.building, TITLES.admin_only], mgmt: [TITLES.building] });
    expect(await digests()).toEqual(before);
  });
});
