import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminLayout from "@/app/admin/layout";
import AdminNotificationsPage from "@/app/admin/notifications/page";
import AdminDashboardPage from "@/app/admin/page";
import BuildingDetailPage from "@/app/admin/system/buildings/[buildingId]/page";
import BuildingsListPage from "@/app/admin/system/buildings/page";
import SystemDashboardPage from "@/app/admin/system/page";
import { POST as sendBulletin } from "@/app/api/admin/bulletin/route";
import { DELETE as deleteComment } from "@/app/api/admin/comments/[id]/route";
import { POST as inviteMgmtRep } from "@/app/api/admin/invite-mgmt/route";
import { PATCH as saveNotificationSettings } from "@/app/api/admin/notification-settings/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { DELETE as deletePost, PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { GET as adminPosts } from "@/app/api/admin/posts/route";
import { POST as addSection, PUT as updateSection } from "@/app/api/admin/sections/route";
import { GET as buildingsList } from "@/app/api/admin/system/buildings-list/route";
import { POST as lookupBbl } from "@/app/api/admin/system/lookup-bbl/route";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { GET as listSignups, PATCH as updateSignup } from "@/app/api/admin/system/signups/route";
import { GET as systemStats } from "@/app/api/admin/system/stats/route";
import { POST as switchBuilding } from "@/app/api/admin/system/switch-building/route";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { GET as buildingRecords } from "@/app/api/building-records/route";
import { POST as addComment } from "@/app/api/comments/route";
import { POST as addPost } from "@/app/api/posts/route";
import { POST as register } from "@/app/api/register/route";
import { GET as listSections } from "@/app/api/sections/route";
import { POST as setLanguage } from "@/app/api/set-language/route";
import { GET as readSettings, PATCH as updateSettings } from "@/app/api/settings/route";
import { POST as translate } from "@/app/api/translate/route";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import PostPage from "@/app/post/[id]/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { createUnitSession, getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { ACCEPTED } from "./helpers/outbox";
import { NOT_FOUND, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Two buildings. Everyone who signs in here belongs to the first, "home". Every route and
// page that takes an id or acts inside a building is then asked about the second, and must
// neither show nor change a single row of it.

// No email leaves the machine: the Resend client is replaced by `send`.
const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send };
  },
}));

// after() only works inside a real request. Here it keeps the work a route hands it, and
// the work is done before a test looks at what the request changed.
const afterTasks = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => unknown) => void afterTasks.push(task),
}));

// The public-records routes ask NYC Open Data. Nothing here may reach it.
const fetchSpy = vi.spyOn(globalThis, "fetch");

beforeEach(() => {
  afterTasks.length = 0;
  // Resend answers with { data, error }; it does not throw when it refuses.
  send.mockResolvedValue(ACCEPTED);
  fetchSpy.mockRejectedValue(new Error("A test tried to reach the network"));
});

/** Every text that belongs to the other building carries this word, in some letter case. */
const MARK = "Otherside";

const HOME_TITLE = "Home hallway light";

async function twoBuildings() {
  // Home has no block and lot, so its own public records need no request to the city.
  const home = await createBuilding({ name: "Home House", address: "1 Home Street" });
  const homeSection = await createSection(home.id, { slug: "issues", name: "Home issues", hasIssueTracking: true });
  const homeUnit = await createUnit(home.id, { label: "1A" });
  const homePost = await createPost(homeSection, { unitId: homeUnit.id, title: HOME_TITLE, status: "reported" });
  await createComment(homePost.id, { unitId: homeUnit.id, body: "Home comment" });
  await prisma.buildingRecord.create({
    data: { buildingId: home.id, recordType: "hpd_violations", url: "https://example.test/home", label: "Home HPD record" },
  });
  const tenantRep = await createAdmin("tenant_rep", home.id);
  const mgmtRep = await createAdmin("mgmt_rep", home.id);
  const systemAdmin = await createAdmin("system_admin", null);
  await prisma.auditLogEntry.create({
    data: { buildingId: home.id, kind: "section_created", actorRole: "tenant_rep", actorId: tenantRep.id, details: { section: "Home laundry" } },
  });

  const building = await createBuilding({
    name: `${MARK} Towers`,
    address: `9 ${MARK} Avenue`,
    block: "1966",
    lot: "36",
    bin: "1059999",
    managementCompany: `${MARK} Realty`,
    replyEmail: "otherside-building@example.test",
  });
  // The same slug and the same unit label as at home: neither is unique across buildings.
  const section = await createSection(building.id, { slug: "issues", name: `${MARK} issues`, description: `${MARK} description`, hasIssueTracking: true });
  const ownSection = await createSection(building.id, { slug: "otherside-only", name: `${MARK} organizing` });
  const unit = await createUnit(building.id, {
    label: "1A",
    qrToken: "otherside-qr-token",
    passwordHash: "otherside-password-hash",
    firstName: `${MARK}-first`,
    lastName: `${MARK}-last`,
    email: "otherside-tenant@example.test",
    username: "otherside_1a",
    phone: "212-555-0199",
  });
  await createUnitSession(unit.id, building.id);
  const byUnit = { unitId: unit.id, status: "reported", isPinned: true } as const;
  const publicPost = await createPost(section, { ...byUnit, title: `${MARK} lobby door`, body: `${MARK} public body` });
  const privatePost = await createPost(ownSection, { ...byUnit, title: `${MARK} rent strike`, body: `${MARK} private body`, visibility: "private" });
  const publicComment = await createComment(publicPost.id, { unitId: unit.id, body: `${MARK} public comment` });
  const privateComment = await createComment(privatePost.id, { unitId: unit.id, body: `${MARK} private comment` });
  const record = await prisma.buildingRecord.create({
    data: { buildingId: building.id, recordType: "hpd_violations", url: "https://example.test/otherside", label: `${MARK} HPD record` },
  });
  const otherTenantRep = await createAdmin("tenant_rep", building.id, { email: "otherside-rep@example.test", name: `${MARK} rep` });
  const otherMgmtRep = await createAdmin("mgmt_rep", building.id, { email: "otherside-mgmt@example.test", name: `${MARK} management` });
  // Someone asking for their building to be added: seen by system admins only.
  const signup = await prisma.buildingSignup.create({
    data: { address: `5 ${MARK} Signup Street`, contactName: `${MARK} applicant`, contactEmail: "otherside-applicant@example.test" },
  });

  // Its audit log: a renamed section, something done to a post, and an entry that belongs to
  // no building at all, which only a system admin outside every building may read.
  const byOtherRep = { actorRole: "tenant_rep", actorId: otherTenantRep.id };
  const logEntries = [
    await prisma.auditLogEntry.create({
      data: { ...byOtherRep, buildingId: building.id, kind: "section_renamed", details: { from: `${MARK} issues`, to: `${MARK} repairs` } },
    }),
    await prisma.auditLogEntry.create({
      data: { ...byOtherRep, buildingId: building.id, kind: "post_pinned", postId: publicPost.id, unitId: unit.id, details: { author: { unit: `${MARK} 1A` } } },
    }),
    await prisma.auditLogEntry.create({
      data: { actorRole: "system_admin", actorId: systemAdmin.id, buildingId: null, kind: "signup_status_changed", subjectId: signup.id, details: { from: `${MARK} pending`, to: "approved" } },
    }),
  ];

  const rows = [building, section, ownSection, unit, publicPost, privatePost, publicComment, privateComment, record, otherTenantRep, otherMgmtRep, signup, ...logEntries];
  const signInAs = {
    unit: () => signInAsUnit(homeUnit),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    // A system admin who has entered the home building.
    systemAdmin: () => signInAsAdmin(systemAdmin, home.id),
  };
  return {
    home: { building: home, section: homeSection, unit: homeUnit, post: homePost, systemAdmin },
    other: { building, section, ownSection, unit, publicPost, privatePost, publicComment, privateComment, signup, ids: rows.map((row) => row.id) },
    signInAs,
  };
}

type Fixture = Awaited<ReturnType<typeof twoBuildings>>;
type Caller = keyof Fixture["signInAs"];

const CALLERS = [
  { caller: "unit", who: "a unit" },
  { caller: "tenantRep", who: "the tenant rep" },
  { caller: "mgmtRep", who: "a management rep" },
  { caller: "systemAdmin", who: "a system admin who has entered a building" },
] as const;

// The accounts of one building. The system routes and pages are closed to all of them.
const BUILDING_ACCOUNTS = CALLERS.filter(({ caller }) => caller !== "systemAdmin");

/** What `text` holds of the other building: the marker, or the id of one of its rows. */
function fromOther(text: string, { other }: Fixture): string[] {
  const found = other.ids.filter((id) => text.includes(id));
  if (text.toLowerCase().includes(MARK.toLowerCase())) found.push(MARK);
  return found;
}

/** Does the request, then the work it left for after the response, and says which rows changed. */
async function changesMadeBy(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  for (const task of afterTasks.splice(0)) await task();
  return { response, changes: rowsChanged(before, await everyRow()) };
}

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const postPage = (id: string) => PostPage({ params: Promise.resolve({ id }) });
const sectionPage = (slug: string) => SectionFeedPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) });
const buildingPage = (buildingId: string) => BuildingDetailPage({ params: Promise.resolve({ buildingId }) });
const adminLayout = () => AdminLayout({ children: null });
const auditLogPage = () => AuditLogPage({ searchParams: Promise.resolve({}) });
const recordsRequest = (buildingId: string, type: string) => buildingRecords(apiRequest(`/api/building-records?buildingId=${buildingId}&type=${type}`));

// Who is refused how. A unit has no admin session; a management rep may change nothing;
// the others are told the row does not exist.
const BY_ADMINS = { unit: 401, tenantRep: 404, mgmtRep: 403, systemAdmin: 404 };
const BY_POSTERS = { unit: 404, tenantRep: 404, mgmtRep: 403, systemAdmin: 404 };
const BY_ANYONE = { unit: 404, tenantRep: 404, mgmtRep: 404, systemAdmin: 404 };

type Attempt = { attempt: string; request: (f: Fixture) => Promise<Response>; status: Record<Caller, number> };

const moderate = (action: string, value?: string) => ({
  attempt: `PATCH /api/admin/posts/[id]/moderate (${action}) on its post`,
  request: ({ other }: Fixture) =>
    moderatePost(apiRequest("/api/admin/posts/x/moderate", { method: "PATCH", body: { action, value } }), withId(other.publicPost.id)),
  status: BY_ADMINS,
});

// An admin's own email settings name the sections whose posts are forwarded to them.
const forwarding = (what: string, sections: (f: Fixture) => string[]) => ({
  attempt: `PATCH /api/admin/notification-settings naming ${what}`,
  request: (f: Fixture) =>
    saveNotificationSettings(
      apiRequest("/api/admin/notification-settings", { method: "PATCH", body: { autoForwardPosts: true, notifyDigest: true, autoForwardSections: sections(f) } }),
    ),
  // A system admin belongs to no building and has no such settings, whatever it names.
  status: { unit: 401, tenantRep: 400, mgmtRep: 400, systemAdmin: 400 },
});

const translation = (what: string, sourceType: string, toLang: string, sourceId: (f: Fixture) => string) => ({
  attempt: `POST /api/translate for ${what}, into ${toLang}`,
  request: (f: Fixture) => translate(apiRequest("/api/translate", { body: { toLang, sourceType, sourceId: sourceId(f) } })),
  status: BY_ANYONE,
});

/** Every request that names a row of another building. */
const ATTEMPTS: Attempt[] = [
  {
    attempt: "POST /api/posts into its section",
    request: ({ other }) => addPost(apiRequest("/api/posts", { body: { title: "Hello", sectionId: other.section.id, content: "From next door." } })),
    status: BY_POSTERS,
  },
  {
    attempt: "POST /api/comments on its public post",
    request: ({ other }) => addComment(apiRequest("/api/comments", { body: { postId: other.publicPost.id, content: "From next door." } })),
    status: BY_ANYONE,
  },
  {
    attempt: "POST /api/comments on its private post",
    request: ({ other }) => addComment(apiRequest("/api/comments", { body: { postId: other.privatePost.id, content: "From next door." } })),
    status: BY_ANYONE,
  },
  {
    attempt: "PATCH /api/admin/posts/[id] on its post",
    request: ({ other }) =>
      updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: false, status: "fixed" } }), withId(other.publicPost.id)),
    status: BY_ADMINS,
  },
  {
    attempt: "DELETE /api/admin/posts/[id] on its post",
    request: ({ other }) => deletePost(apiRequest("/api/admin/posts/x", { method: "DELETE" }), withId(other.privatePost.id)),
    status: BY_ADMINS,
  },
  moderate("pin"),
  moderate("unpin"),
  moderate("status", "fixed"),
  moderate("delete"),
  {
    attempt: "DELETE /api/admin/comments/[id] on its comment",
    request: ({ other }) => deleteComment(apiRequest("/api/admin/comments/x", { method: "DELETE" }), withId(other.publicComment.id)),
    status: BY_ADMINS,
  },
  {
    attempt: "POST /api/admin/bulletin into its section",
    request: ({ other }) => sendBulletin(apiRequest("/api/admin/bulletin", { body: { title: "Notice", content: "From next door.", sectionId: other.section.id } })),
    status: BY_ADMINS,
  },
  {
    attempt: "PUT /api/admin/sections on its section",
    request: ({ other }) =>
      updateSection(apiRequest("/api/admin/sections", { method: "PUT", body: { id: other.section.id, name: "Renamed", hasIssueTracking: false, sortOrder: 9 } })),
    status: BY_ADMINS,
  },
  {
    // A new code would be a way to sign in as that unit, and signs its tenant out.
    attempt: "POST /api/admin/units/[id]/rotate on its unit",
    request: ({ other }) => rotateQrCode(apiRequest("/api/admin/units/x/rotate", { method: "POST" }), withId(other.unit.id)),
    status: BY_ADMINS,
  },
  forwarding("its section", ({ other }) => [other.section.id]),
  forwarding("its section among the caller's own", ({ home, other }) => [home.section.id, other.ownSection.id]),
  translation("the title of its public post", "post_title", "en", ({ other }) => other.publicPost.id),
  translation("the title of its public post", "post_title", "es", ({ other }) => other.publicPost.id),
  translation("the body of its private post", "post_body", "en", ({ other }) => other.privatePost.id),
  translation("its comment", "comment_body", "en", ({ other }) => other.publicComment.id),
  translation("its comment", "comment_body", "es", ({ other }) => other.publicComment.id),
];

describe.each(CALLERS)("the rows of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("are out of reach of $attempt", async ({ request, status }) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { response, changes } = await changesMadeBy(() => request(f));

    expect(response.status).toBe(status[caller]);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("are missing from the lists of sections, posts and units, and from the caller's settings", async () => {
    const f = await twoBuildings();
    await f.signInAs[caller]();
    const adminsOnly = caller === "unit" ? 401 : 200;

    const sections = await listSections();
    const posts = await adminPosts();
    const units = await adminUnits();
    const settings = await readSettings();

    expect([sections.status, posts.status, units.status]).toEqual([200, adminsOnly, adminsOnly]);
    const [sectionsText, postsText, unitsText, settingsText] = await Promise.all([sections.text(), posts.text(), units.text(), settings.text()]);
    expect(fromOther(sectionsText + postsText + unitsText + settingsText, f)).toEqual([]);
    // The lists are not simply empty: the caller's own building is in them.
    expect(sectionsText).toContain("Home issues");
    if (caller !== "unit") {
      expect(postsText).toContain(HOME_TITLE);
      expect(unitsText).toContain(f.home.unit.id);
    }
  });

  it("are not found by the post page or by the page of a section that only the other building has", async () => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    await expect(postPage(f.other.publicPost.id)).rejects.toMatchObject(NOT_FOUND);
    await expect(postPage(f.other.privatePost.id)).rejects.toMatchObject(NOT_FOUND);
    await expect(sectionPage("otherside-only")).rejects.toMatchObject(NOT_FOUND);
    // The caller's own post opens, so the page is not refusing everything.
    await expect(postPage(f.home.post.id)).resolves.toBeDefined();
  });

  it("are neither read nor shown by the dashboard, a section with the same slug, the audit log, the admin pages or the admin layout", async () => {
    const f = await twoBuildings();
    await f.signInAs[caller]();
    // A unit has no admin pages to open, and a management rep no audit log.
    const adminPages = caller === "unit" ? [] : [() => AdminDashboardPage(), () => AdminNotificationsPage()];
    const tenantSidePages = caller === "mgmtRep" ? [] : [auditLogPage];
    const pages = [() => DashboardPage(), () => sectionPage("issues"), adminLayout, ...tenantSidePages, ...adminPages];

    for (const page of pages) {
      expect(fromOther(await rowsReadBy(page), f)).toEqual([]);
      expect(fromOther(pageText(await page()), f)).toEqual([]);
    }
    expect(pageText(await DashboardPage())).toContain(HOME_TITLE);
    expect(pageText(await sectionPage("issues"))).toContain(HOME_TITLE);
    // The audit log is not simply empty either: the caller's own building is in it.
    if (caller === "mgmtRep") await expect(auditLogPage()).rejects.toMatchObject(NOT_FOUND);
    else expect(pageText(await auditLogPage())).toContain("Home laundry");
    if (caller === "unit") {
      await expect(AdminDashboardPage()).rejects.toMatchObject(redirectTo("/admin/login"));
      await expect(AdminNotificationsPage()).rejects.toMatchObject(redirectTo("/admin/login"));
    } else {
      expect(pageText(await adminLayout())).toContain("Home House");
      // The notification settings offer the sections of the admin's own building. A system
      // admin belongs to none, and is shown the name of the one it has entered.
      expect(pageText(await AdminNotificationsPage())).toContain(caller === "systemAdmin" ? "Home House" : "Home issues");
    }
  });
});

describe.each(BUILDING_ACCOUNTS)("the public records of another building, for $who", ({ caller }) => {
  // Only a system admin may name a building here. The other building has a block and lot,
  // so answering for it would mean a request to the city; home has none.
  it.each([
    ["rent_stabilization", 200],
    ["hpd_violations", 400],
    ["dob_violations", 400],
  ])("are not what GET /api/building-records?buildingId= answers with (%s)", async (type, status) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const response = await recordsRequest(f.other.building.id, type);

    expect(response.status).toBe(status);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("a building named in the body of a request", () => {
  const smuggled = ({ other }: Fixture) => ({ buildingId: other.building.id, building_id: other.building.id });

  /** The request went through at home: something changed, and none of it has to do with the other building. */
  function expectChangesAtHomeOnly(changes: Awaited<ReturnType<typeof changesMadeBy>>["changes"], f: Fixture) {
    expect(changes).not.toEqual([]);
    expect(changes.filter(({ row }) => fromOther(JSON.stringify(row), f).length > 0)).toEqual([]);
  }

  it.each(["tenantRep", "systemAdmin"] as const)("is ignored by POST /api/admin/sections for %s: the section is added at home", async (caller) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { response, changes } = await changesMadeBy(() =>
      addSection(apiRequest("/api/admin/sections", { body: { name: "Parking", slug: "parking", ...smuggled(f) } })),
    );

    expect(response.status).toBe(201);
    expectChangesAtHomeOnly(changes, f);
    // The section, and the entry in the audit log that says it was added: both at home.
    expect(changes.sort((a, b) => a.table.localeCompare(b.table))).toMatchObject([
      { table: "audit_log", change: "added", row: { kind: "section_created", building_id: f.home.building.id } },
      { table: "sections", change: "added", row: { slug: "parking", building_id: f.home.building.id } },
    ]);
  });

  it.each(["unit", "tenantRep", "systemAdmin"] as const)("is ignored by POST /api/posts for %s: the post is added at home", async (caller) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { response, changes } = await changesMadeBy(() =>
      addPost(apiRequest("/api/posts", { body: { title: "Bike room", sectionId: f.home.section.id, content: "Who has the key?", ...smuggled(f) } })),
    );

    expect(response.status).toBe(200);
    expectChangesAtHomeOnly(changes, f);
    expect(await prisma.post.findFirst({ where: { title: "Bike room" } })).toMatchObject({ buildingId: f.home.building.id, sectionId: f.home.section.id });
  });

  it.each(["tenantRep", "systemAdmin"] as const)("is ignored by POST /api/admin/bulletin for %s: the bulletin is added at home", async (caller) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { response, changes } = await changesMadeBy(() =>
      sendBulletin(apiRequest("/api/admin/bulletin", { body: { title: "Water off", content: "Tuesday, 9 to 12.", sectionId: f.home.section.id, ...smuggled(f) } })),
    );

    expect(response.status).toBe(200);
    expectChangesAtHomeOnly(changes, f);
    expect(await prisma.post.findFirst({ where: { title: "Water off" } })).toMatchObject({ buildingId: f.home.building.id });
  });

  it.each(["tenantRep", "systemAdmin"] as const)("is ignored by POST /api/admin/invite-mgmt for %s: no account is added anywhere else", async (caller) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { changes } = await changesMadeBy(() =>
      inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body: { email: "new-manager@example.test", name: "New manager", role: "tenant_rep", ...smuggled(f) } })),
    );

    // The invitation itself belongs to the accounts tests. Here: whatever it created is at
    // home, and it is a management rep whatever role was asked for.
    expectChangesAtHomeOnly(changes, f);
    const invited = await prisma.admin.findMany({ where: { email: "new-manager@example.test" } });
    expect(invited).toMatchObject([{ buildingId: f.home.building.id, role: "mgmt_rep" }]);
  });

  it.each(["tenantRep", "mgmtRep"] as const)("is ignored by PATCH /api/admin/notification-settings for %s, and so is an admin: the settings saved are the caller's own", async (caller) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();
    const me = await getSession();
    const otherRep = await prisma.admin.findUniqueOrThrow({ where: { email: "otherside-rep@example.test" } });

    const { response, changes } = await changesMadeBy(() =>
      saveNotificationSettings(
        apiRequest("/api/admin/notification-settings", {
          method: "PATCH",
          body: { notifyDigest: true, autoForwardSections: [f.home.section.id], id: otherRep.id, adminId: otherRep.id, ...smuggled(f) },
        }),
      ),
    );

    expect(response.status).toBe(200);
    expectChangesAtHomeOnly(changes, f);
    expect(changes).toMatchObject([{ table: "admins", change: "changed", row: { id: me?.type === "admin" && me.adminId, building_id: f.home.building.id } }]);
  });

  it("is ignored by PATCH /api/settings and POST /api/register: each writes to the caller's own unit and no other", async () => {
    const f = await twoBuildings();
    // A unit whose door code has been scanned, and whose tenant has not registered yet.
    const newcomer = await createUnit(f.home.building.id, { isRegistered: false });
    const naming = { id: f.other.unit.id, unitId: f.other.unit.id, ...smuggled(f) };

    await f.signInAs.unit();
    const settings = await changesMadeBy(() => updateSettings(apiRequest("/api/settings", { method: "PATCH", body: { notifyComments: false, ...naming } })));
    await signInAsUnit(newcomer);
    const registration = await changesMadeBy(() =>
      register(apiRequest("/api/register", { body: { firstName: "Mallory", email: "mallory@example.test", username: "mallory_1b", password: "a-long-test-password", ...naming } })),
    );

    // What these routes accept belongs to the accounts tests. Here: the one unit they wrote to is the caller's.
    for (const [{ response, changes }, caller] of [[settings, f.home.unit], [registration, newcomer]] as const) {
      expect(response.status).toBe(200);
      expect(changes.filter(({ table }) => table === "units")).toMatchObject([{ change: "changed", row: { id: caller.id } }]);
      expect(changes.filter(({ row }) => fromOther(JSON.stringify(row), f).length > 0)).toEqual([]);
    }
  });

  it("is ignored by POST /api/set-language: only the caller's own unit changes", async () => {
    const f = await twoBuildings();
    await f.signInAs.unit();

    const { response, changes } = await changesMadeBy(() =>
      setLanguage(apiRequest("/api/set-language", { body: { lang: "es", unitId: f.other.unit.id, ...smuggled(f) } })),
    );

    expect(response.status).toBe(200);
    expect(changes).toMatchObject([{ table: "units", change: "changed", row: { id: f.home.unit.id, language: "es" } }]);
  });
});

describe("POST /api/send-report", () => {
  // The route reads RESEND_API_KEY when it is first loaded, so it is loaded with one here.
  async function sendReportRoute() {
    vi.stubEnv("RESEND_API_KEY", "test-key");
    vi.resetModules();
    return (await import("@/app/api/send-report/route")).POST;
  }

  it.each(["unit", "tenantRep", "systemAdmin"] as const)("writes in the name of the caller's own building for %s, with nothing of another", async (caller) => {
    const sendReport = await sendReportRoute();
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { response, changes } = await changesMadeBy(() =>
      sendReport(apiRequest("/api/send-report", { body: { to: "management@example.test", subject: "No heat", message: "No heat since Monday.", buildingId: f.other.building.id } })),
    );

    expect(response.status).toBe(200);
    expect(changes.filter(({ row }) => fromOther(JSON.stringify(row), f).length > 0)).toEqual([]);
    const emails = JSON.stringify(send.mock.calls);
    expect(emails).toContain("Home House");
    expect(fromOther(emails, f)).toEqual([]);
  });
});

describe.each(BUILDING_ACCOUNTS)("the system routes and pages, for $who", ({ caller }) => {
  const onboarding = { address: "3 Third Street", borough: "manhattan", zip: "10027", floors: 2, totalUnits: 4, tenantRepEmail: "rep-three@example.test", tenantRepPassword: "a-test-password" };

  it.each<[string, (f: Fixture) => Promise<Response>]>([
    ["GET /api/admin/system/signups", () => listSignups()],
    [
      "PATCH /api/admin/system/signups",
      ({ other }) => updateSignup(apiRequest("/api/admin/system/signups", { method: "PATCH", body: { id: other.signup.id, status: "approved" } })),
    ],
    ["GET /api/admin/system/stats", () => systemStats()],
    ["GET /api/admin/system/buildings-list", () => buildingsList()],
    ["POST /api/admin/system/lookup-bbl", () => lookupBbl(apiRequest("/api/admin/system/lookup-bbl", { body: { address: "9 Otherside Avenue", borough: "manhattan" } }))],
    ["POST /api/admin/system/onboard", () => onboard(apiRequest("/api/admin/system/onboard", { body: onboarding }))],
    [
      "POST /api/admin/system/switch-building",
      ({ other }) => switchBuilding(apiRequest("/api/admin/system/switch-building", { body: { buildingId: other.building.id } })),
    ],
  ])("%s is refused, and tells and changes nothing", async (_, request) => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    const { response, changes } = await changesMadeBy(() => request(f));

    expect(response.status).toBe(401);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    // Still in the building they came from.
    expect(await getSession()).toMatchObject({ buildingId: f.home.building.id });
  });

  it("the system pages send them to the admin sign-in", async () => {
    const f = await twoBuildings();
    await f.signInAs[caller]();

    await expect(SystemDashboardPage()).rejects.toMatchObject(redirectTo("/admin/login"));
    await expect(BuildingsListPage()).rejects.toMatchObject(redirectTo("/admin/login"));
    await expect(buildingPage(f.other.building.id)).rejects.toMatchObject(redirectTo("/admin/login"));
    await expect(buildingPage(f.home.building.id)).rejects.toMatchObject(redirectTo("/admin/login"));
  });
});

describe("a system admin", () => {
  const enter = (buildingId: unknown) => switchBuilding(apiRequest("/api/admin/system/switch-building", { body: { buildingId } }));

  it("acts on the new building only, once it has left one for another", async () => {
    const f = await twoBuildings();
    await f.signInAs.systemAdmin();

    expect((await enter(f.other.building.id)).status).toBe(200);

    const posts = await (await adminPosts()).text();
    expect(posts).toContain(`${MARK} rent strike`);
    expect(posts).not.toContain(HOME_TITLE);
    expect(await (await listSections()).text()).not.toContain("Home issues");
    await expect(postPage(f.home.post.id)).rejects.toMatchObject(NOT_FOUND);
    const { response, changes } = await changesMadeBy(() =>
      updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: true } }), withId(f.home.post.id)),
    );
    expect(response.status).toBe(404);
    expect(changes).toEqual([]);
  });

  it("stays where it is when it asks for a building that does not exist", async () => {
    const f = await twoBuildings();
    await f.signInAs.systemAdmin();

    const { response, changes } = await changesMadeBy(() => enter("00000000-0000-4000-8000-000000000000"));

    expect(response.status).toBe(404);
    expect(changes).toEqual([]);
    expect(await getSession()).toMatchObject({ buildingId: f.home.building.id });
  });

  it("can add nothing to any building while it has entered none", async () => {
    const f = await twoBuildings();
    await signInAsAdmin(f.home.systemAdmin);
    const sectionId = f.other.section.id;

    for (const request of [
      () => addPost(apiRequest("/api/posts", { body: { title: "Hello", sectionId, content: "From the system view." } })),
      () => sendBulletin(apiRequest("/api/admin/bulletin", { body: { title: "Notice", content: "From the system view.", sectionId } })),
      () => addSection(apiRequest("/api/admin/sections", { body: { name: "Parking", slug: "parking" } })),
      () => inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body: { email: "new-manager@example.test" } })),
    ]) {
      const { response, changes } = await changesMadeBy(request);
      expect(response.status).toBe(400);
      expect(changes).toEqual([]);
    }
    expect(await (await listSections()).json()).toEqual([]);
  });

  it("reads the audit log of the building it has entered, and with none entered only what belongs to no building", async () => {
    const f = await twoBuildings();

    await f.signInAs.systemAdmin();
    const inside = pageText(await auditLogPage());
    await signInAsAdmin(f.home.systemAdmin);
    const outside = pageText(await auditLogPage());

    expect(inside).toContain("Home laundry");
    expect(fromOther(inside, f)).toEqual([]);
    // Outside: the signup request's entry, and neither building's.
    expect(outside).toContain(`${MARK} pending`);
    expect(outside).not.toMatch(/Home laundry|repairs|1A/);
  });

  // The two places where a system admin reaches a building other than the one it has
  // entered, both on purpose: the system pages list every building, and their records tab
  // asks for a building by id.
  it("is shown any building on the system pages, whichever building it has entered", async () => {
    const f = await twoBuildings();
    await f.signInAs.systemAdmin();

    expect(pageText(await buildingPage(f.other.building.id))).toContain(`${MARK} Towers`);
    expect(pageText(await BuildingsListPage())).toContain(`${MARK} Towers`);
  });

  it("may ask for the public records of a building it names, and nobody else's are fetched", async () => {
    const f = await twoBuildings();
    await f.signInAs.systemAdmin();
    fetchSpy.mockResolvedValue(Response.json([]));

    const response = await recordsRequest(f.other.building.id, "hpd_violations");

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // The one request is about the other building's block and lot.
    const asked = decodeURIComponent(String(fetchSpy.mock.calls[0][0]));
    expect(asked).toContain("block='1966' AND lot='36'");
  });
});
