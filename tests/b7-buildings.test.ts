import { describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => ({ sendTenantRepInvite: vi.fn(), sendRoleAddedEmail: vi.fn() }));
vi.mock("@/lib/email", async (original) => ({ ...(await original<typeof import("@/lib/email")>()), ...mail }));

import AdminNotificationsPage from "@/app/admin/notifications/page";
import AdminDashboardPage from "@/app/admin/page";
import { GET as listBuildings } from "@/app/api/admin/buildings/route";
import { POST as createBulletin } from "@/app/api/admin/bulletin/route";
import { PATCH as saveSettings } from "@/app/api/admin/notification-settings/route";
import { PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { GET as adminPosts } from "@/app/api/admin/posts/route";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { POST as switchBuilding } from "@/app/api/admin/system/switch-building/route";
import { GET as adminUnits } from "@/app/api/admin/units/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { POST as tenantLogin } from "@/app/api/auth/tenant/route";
import { POST as createComment } from "@/app/api/comments/route";
import { PATCH as markReport } from "@/app/api/reports/[id]/route";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import SkillsPage from "@/app/mutual-aid/skills/page";
import PostPage from "@/app/post/[id]/page";
import PostPrintPage from "@/app/post/[id]/print/page";
import ReportsPage from "@/app/reports/page";
import SectionPage from "@/app/section/[slug]/page";
import { auditWording, readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { appStrings } from "@/i18n/strings";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { auditEntries, auditEntry } from "./helpers/audit-log";
import { requestCookies } from "./helpers/cookies";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createPost, createRole, createSection, createUnit, giveRole } from "./helpers/factories";
import { NOT_FOUND, elementsNamed, pageText, rowsReadBy } from "./helpers/page";
import { createReport } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

// One admin account, several buildings. An account has a role in each building it belongs
// to and acts in one building at a time: the one its session is in. What it may do is its
// role in that building, read again for every request. On the tenant side in one building
// and on the management side in another, nothing of the first reaches it in the second.

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const switchTo = (buildingId: unknown) => switchBuilding(apiRequest("/api/admin/system/switch-building", { body: { buildingId } }));
const sessionRows = () => prisma.session.findMany({ select: { adminId: true, buildingId: true } });

/** Every text in the building the account is tenant rep of carries this word. */
const MARK = "Homeside";

/**
 * Two buildings and one account: the tenant rep of "home", and a management rep of "away".
 * Each building has a section management may read, a tenant-only section, and posts for the
 * whole building, in the tenant-only section and for the tenant rep only.
 */
async function scene() {
  const home = await createBuilding({ name: `${MARK} House`, createdAt: new Date("2026-01-01") });
  const away = await createBuilding({ name: "Away Towers", createdAt: new Date("2026-02-01") });
  const account = await createAdmin("tenant_rep", home.id, { email: "organizer@example.test", name: "Olga Organizer", createdAt: new Date("2026-03-01") });
  await giveRole(account, away.id, "mgmt_rep");

  const sections = async (building: { id: string }, mark: string) => ({
    open: await createSection(building.id, { slug: "issues", name: `${mark} issues`, hasIssueTracking: true }),
    closed: await createSection(building.id, { slug: "organizing", name: `${mark} organizing`, tenantOnly: true }),
  });
  const posts = async (building: { id: string }, mark: string) => {
    const unit = await createUnit(building.id, { label: "1A" });
    const s = await sections(building, mark);
    return {
      unit,
      sections: s,
      open: await createPost(s.open, { unitId: unit.id, title: `${mark} hallway light`, status: "reported" }),
      closed: await createPost(s.closed, { unitId: unit.id, title: `${mark} rent strike` }),
      forRep: await createPost(s.open, { unitId: unit.id, title: `${mark} leak for the rep`, visibility: "admin_only" }),
      report: await createReport(building.id, { unitId: unit.id, subject: `${mark} complaint` }),
    };
  };
  return { home, away, account, atHome: await posts(home, MARK), atAway: await posts(away, "Away") };
}

const inHome = (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin({ ...s.account, buildingId: s.home.id });
const inAway = (s: Awaited<ReturnType<typeof scene>>) => signInAsAdmin({ ...s.account, buildingId: s.away.id });

describe("a session", () => {
  it("is in one building, with the role the account has there", async () => {
    const s = await scene();

    await inHome(s);
    expect(await getSession()).toMatchObject({ adminId: s.account.id, buildingId: s.home.id, role: "tenant_rep", side: "tenant" });

    await inAway(s);
    expect(await getSession()).toMatchObject({ adminId: s.account.id, buildingId: s.away.id, role: "mgmt_rep", side: "management", permissions: ["comment"] });
  });

  it("is none in a building the account has no role in, and none without a building", async () => {
    const s = await scene();
    const third = await createBuilding();

    await signInAsAdmin({ ...s.account, buildingId: third.id });
    expect(await getSession()).toBeNull();

    await signInAsAdmin({ ...s.account, buildingId: null });
    expect(await getSession()).toBeNull();
  });

  it.each([
    ["at the admin sign-in", () => adminLogin(apiRequest("/api/auth/admin", { body: { email: "organizer@example.test", password: "the-organizer's-password" } }))],
    ["at the tenants' sign-in, by address", () => tenantLogin(apiRequest("/api/auth/tenant", { body: { username: "organizer@example.test", password: "the-organizer's-password" } }))],
  ])("starts, %s, in the building the account has had a role in the longest", async (_, signIn) => {
    const s = await scene();
    await prisma.admin.update({ where: { id: s.account.id }, data: { passwordHash: await passwordHashFor("the-organizer's-password") } });

    const response = await signIn();

    expect(response.status).toBe(200);
    expect(await sessionRows()).toEqual([{ adminId: s.account.id, buildingId: s.home.id }]);
    expect(await getSession()).toMatchObject({ buildingId: s.home.id, role: "tenant_rep" });
  });
});

describe("POST /api/admin/system/switch-building, for an account with a role in several buildings", () => {
  it("takes it to another of its buildings, where it has the role it has there", async () => {
    const s = await scene();
    await inHome(s);

    const response = await switchTo(s.away.id);

    expect(response.status).toBe(200);
    expect(await sessionRows()).toEqual([{ adminId: s.account.id, buildingId: s.away.id }]);
    expect(await getSession()).toMatchObject({ buildingId: s.away.id, role: "mgmt_rep", side: "management" });

    expect((await switchTo(s.home.id)).status).toBe(200);
    expect(await getSession()).toMatchObject({ buildingId: s.home.id, role: "tenant_rep", side: "tenant" });
  });

  it("is not recorded: an account that has a role in a building is no visitor there", async () => {
    const s = await scene();
    await inHome(s);

    await switchTo(s.away.id);
    await switchTo(s.home.id);

    expect(await auditEntries()).toEqual([]);
  });

  it("is still recorded for a system admin, who has a role in none", async () => {
    const s = await scene();
    const systemAdmin = await createAdmin("system_admin", null);
    await signInAsAdmin(systemAdmin);

    await switchTo(s.home.id);

    expect(await auditEntries()).toEqual([auditEntry({ kind: "building_entered", buildingId: s.home.id, actorRole: "system_admin", actorId: systemAdmin.id })]);
  });

  it("takes it nowhere it has no role: a building it does not belong to is answered like one that does not exist", async () => {
    const s = await scene();
    const third = await createBuilding({ name: "Third Court" });
    await inHome(s);
    const before = await everyRow();

    const stranger = await switchTo(third.id);
    const missing = await switchTo("00000000-0000-4000-8000-000000000000");

    // As a tenant rep or a management rep was always answered by this route.
    expect(stranger.status).toBe(401);
    expect(await stranger.json()).toEqual(await missing.json());
    expect(missing.status).toBe(401);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(await getSession()).toMatchObject({ buildingId: s.home.id });
  });

  it.each([
    ["no building at all", null],
    ["a building that is not text", { id: "home" }],
    ["a list of buildings", ["home"]],
    ["a number", 7],
    ["an id with a NUL character", "home\0"],
    ["nothing", undefined],
  ])("refuses %s: only a system admin is ever in no building", async (_, buildingId) => {
    const s = await scene();
    await inHome(s);
    const before = await everyRow();

    expect((await switchTo(buildingId)).status).toBe(401);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(await getSession()).toMatchObject({ buildingId: s.home.id });
  });

  it("gives an account with a role in one building nowhere else to go", async () => {
    const s = await scene();
    const single = await createAdmin("tenant_rep", s.away.id);
    await signInAsAdmin(single);
    const before = await everyRow();

    expect((await switchTo(s.home.id)).status).toBe(401);
    expect((await switchTo(s.away.id)).status).toBe(200);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is refused to a unit and to a visitor with no session, as before", async () => {
    const s = await scene();

    expect((await switchTo(s.home.id)).status).toBe(401);
    await signInAsUnit(s.atHome.unit);
    expect((await switchTo(s.away.id)).status).toBe(401);
  });

  it("stops working for a building the moment the account's role there is taken away", async () => {
    const s = await scene();
    await inHome(s);
    await prisma.adminMembership.deleteMany({ where: { adminId: s.account.id, buildingId: s.away.id } });

    expect((await switchTo(s.away.id)).status).toBe(401);
    expect(await getSession()).toMatchObject({ buildingId: s.home.id });
  });
});

describe("GET /api/admin/buildings", () => {
  it("lists an account's own buildings, by name, and says which one it is in", async () => {
    const s = await scene();
    await createBuilding({ name: "Third Court" });
    await inAway(s);

    const response = await listBuildings();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { id: s.away.id, name: "Away Towers", address: s.away.address, borough: "manhattan", current: true },
      { id: s.home.id, name: `${MARK} House`, address: s.home.address, borough: "manhattan", current: false },
    ]);
  });

  it("lists every building for a system admin, and none for anyone who is not an admin", async () => {
    const s = await scene();

    expect((await listBuildings()).status).toBe(401);
    await signInAsUnit(s.atHome.unit);
    expect((await listBuildings()).status).toBe(401);

    await signInAsAdmin(await createAdmin("system_admin", null), s.home.id);
    const listed = (await (await listBuildings()).json()) as { name: string; current: boolean }[];
    expect(listed.map((building) => [building.name, building.current])).toEqual([["Away Towers", false], [`${MARK} House`, true]]);
  });
});

describe("on the tenant side in one building and on the management side in another", () => {
  it("the account is the tenant rep at home: it reads and does what a tenant rep does", async () => {
    const s = await scene();
    await inHome(s);

    const dashboard = pageText(await DashboardPage());
    for (const title of [s.atHome.open.title, s.atHome.closed.title, s.atHome.forRep.title]) expect(dashboard).toContain(title);
    expect(dashboard).not.toContain("Away");
    expect((await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: true } }), withId(s.atHome.open.id))).status).toBe(200);
    expect(pageText(await ReportsPage())).toContain(s.atHome.report.subject);
    expect(pageText(await AuditLogPage({ searchParams: Promise.resolve({}) }))).toContain("Pinned a post");
  });

  it("in the other building it is a management rep and nothing more, whatever it is at home", async () => {
    const s = await scene();
    await inAway(s);

    // What a management rep of that building reads: the posts for the whole building, outside a tenant-only section.
    const dashboard = pageText(await DashboardPage());
    expect(dashboard).toContain(s.atAway.open.title);
    expect(dashboard).not.toContain(s.atAway.closed.title);
    expect(dashboard).not.toContain(s.atAway.forRep.title);
    expect(dashboard).not.toContain("organizing");
    const listed = (await (await adminPosts()).json()) as { title: string }[];
    expect(listed.map((post) => post.title)).toEqual([s.atAway.open.title]);
    const units = (await (await adminUnits()).json()) as Record<string, unknown>[];
    expect(units.map((unit) => Object.keys(unit).sort())).toEqual([["_count", "floor", "id", "label", "letter"]]);

    // What it is refused there, as any management rep is.
    await expect(PostPage(withId(s.atAway.closed.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(PostPage(withId(s.atAway.forRep.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(SectionPage({ params: Promise.resolve({ slug: "organizing" }), searchParams: Promise.resolve({}) })).rejects.toMatchObject(NOT_FOUND);
    await expect(ReportsPage()).rejects.toMatchObject(NOT_FOUND);
    await expect(AuditLogPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject(NOT_FOUND);
    await expect(SkillsPage()).rejects.toMatchObject(NOT_FOUND);
    await expect(PostPrintPage(withId(s.atAway.open.id))).rejects.toMatchObject(NOT_FOUND);
    expect((await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: true } }), withId(s.atAway.open.id))).status).toBe(403);
    expect((await createBulletin(apiRequest("/api/admin/bulletin", { body: { title: "From management", content: "Text", sectionId: s.atAway.sections.open.id } }))).status).toBe(403);
    expect((await markReport(apiRequest("/api/reports/x", { method: "PATCH", body: { status: "resolved" } }), withId(s.atAway.report.id))).status).toBe(404);
    // It still comments, as a management rep does, and the comment says which side wrote it.
    expect((await createComment(apiRequest("/api/comments", { body: { postId: s.atAway.open.id, content: "From the management side" } }))).status).toBe(200);
    expect(await prisma.comment.findFirstOrThrow({ where: { postId: s.atAway.open.id } })).toMatchObject({ adminId: s.account.id, authorRole: "mgmt_rep", authorSide: "management" });
  });

  it("nothing of the building it is the tenant rep of reaches it in the other one", async () => {
    const s = await scene();
    await inAway(s);
    const homeIds = [s.home.id, s.atHome.open.id, s.atHome.closed.id, s.atHome.forRep.id, s.atHome.report.id, s.atHome.unit.id];
    const ofHome = (text: string) => [...homeIds.filter((id) => text.includes(id)), ...(text.includes(MARK) ? [MARK] : [])];

    for (const page of [() => DashboardPage(), () => AdminDashboardPage(), () => AdminNotificationsPage(), () => PostPage(withId(s.atAway.open.id))]) {
      // Not among the rows the page read, and not in what it was about to show.
      expect(ofHome(await rowsReadBy(page))).toEqual([]);
      expect(ofHome(pageText(await page()))).toEqual([]);
    }
    for (const post of [s.atHome.open, s.atHome.closed, s.atHome.forRep]) {
      await expect(PostPage(withId(post.id))).rejects.toMatchObject(NOT_FOUND);
      expect((await createComment(apiRequest("/api/comments", { body: { postId: post.id, content: "Reaching across" } }))).status).toBe(404);
      expect((await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: true } }), withId(post.id))).status).toBe(403);
    }
    expect(ofHome(await (await adminPosts()).text())).toEqual([]);
    expect(ofHome(await (await adminUnits()).text())).toEqual([]);
  });

  it("and nothing of the other building's tenant side reaches it at home", async () => {
    const s = await scene();
    await inHome(s);

    for (const post of [s.atAway.open, s.atAway.closed, s.atAway.forRep]) {
      await expect(PostPage(withId(post.id))).rejects.toMatchObject(NOT_FOUND);
      expect((await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: true } }), withId(post.id))).status).toBe(404);
    }
    expect(pageText(await DashboardPage())).not.toContain("Away");
    expect(pageText(await ReportsPage())).not.toContain("Away");
  });

  it("the dashboard offers it in each building what its role there can use", async () => {
    const s = await scene();
    const offered = async () => {
      const words = pageText(await DashboardPage()).split(" ");
      return ["/send-report", "/reports", "/new-post", "/mutual-aid/skills"].filter((href) => words.includes(href));
    };

    await inHome(s);
    expect(await offered()).toEqual(["/send-report", "/reports", "/new-post", "/mutual-aid/skills"]);

    await inAway(s);
    expect(await offered()).toEqual([]);
    expect(elementsNamed(await AdminDashboardPage(), "InviteMgmtForm")).toEqual([]);
  });
});

describe("the email settings an admin has", () => {
  const save = (body: unknown) => saveSettings(apiRequest("/api/admin/notification-settings", { method: "PATCH", body }));
  const settings = async (adminId: string) =>
    Object.fromEntries(
      (await prisma.adminMembership.findMany({ where: { adminId }, select: { buildingId: true, autoForwardPosts: true, autoForwardSections: true, notifyDigest: true } })).map(({ buildingId, ...rest }) => [buildingId, rest]),
    );
  const OFF = { autoForwardPosts: false, autoForwardSections: [], notifyDigest: false };

  it("are the ones of the building it is in: saved there, and nowhere else", async () => {
    const s = await scene();

    await inHome(s);
    expect((await save({ autoForwardPosts: true, autoForwardSections: [s.atHome.sections.closed.id] })).status).toBe(200);
    expect(await settings(s.account.id)).toEqual({ [s.home.id]: { ...OFF, autoForwardPosts: true, autoForwardSections: [s.atHome.sections.closed.id] }, [s.away.id]: OFF });

    await inAway(s);
    expect((await save({ notifyDigest: true })).status).toBe(200);
    expect(await settings(s.account.id)).toEqual({
      [s.home.id]: { ...OFF, autoForwardPosts: true, autoForwardSections: [s.atHome.sections.closed.id] },
      [s.away.id]: { ...OFF, notifyDigest: true },
    });
  });

  it("offer it the sections it is shown in that building: no tenant-only section where it is a management rep, and none of another building", async () => {
    const s = await scene();
    await inAway(s);
    const before = await settings(s.account.id);

    // A tenant-only section of the building it is a management rep of, and a section of the building it is the tenant rep of.
    expect((await save({ autoForwardSections: [s.atAway.sections.closed.id] })).status).toBe(400);
    expect((await save({ autoForwardSections: [s.atHome.sections.open.id] })).status).toBe(400);
    expect((await save({ autoForwardSections: [s.atAway.sections.open.id] })).status).toBe(200);

    expect(await settings(s.account.id)).toEqual({ ...before, [s.away.id]: { ...OFF, autoForwardSections: [s.atAway.sections.open.id] } });
    const offered = elementsNamed(await AdminNotificationsPage(), "AdminNotificationSettings")[0].sections;
    expect(offered).toEqual([{ id: s.atAway.sections.open.id, name: "Away issues" }]);
  });
});

describe("POST /api/admin/system/onboard, for a tenant rep whose address has an account", () => {
  const body = (email: string) => ({
    address: "12 Third Court", borough: "manhattan", zip: "10027", floors: 2, totalUnits: 2,
    tenantRepName: "A name the system admin typed", tenantRepEmail: email, tenantRepPassword: "a-password-the-system-admin-typed",
  });

  it("makes that account the tenant rep of the new building as well: no second account, and its password stays its own", async () => {
    const s = await scene();
    const password = await passwordHashFor("the-organizer's-password");
    await prisma.admin.update({ where: { id: s.account.id }, data: { passwordHash: password } });
    const systemAdmin = await createAdmin("system_admin", null);
    await signInAsAdmin(systemAdmin);
    const accounts = await prisma.admin.count();

    const response = await onboard(apiRequest("/api/admin/system/onboard", { body: body("Organizer@example.test") }));

    expect(response.status).toBe(200);
    const { buildingId, existingAccount } = await response.json();
    expect(existingAccount).toBe(true);
    expect(await prisma.admin.count()).toBe(accounts);
    expect(await prisma.admin.findUniqueOrThrow({ where: { id: s.account.id } })).toMatchObject({ name: "Olga Organizer", passwordHash: password });
    expect(await prisma.adminMembership.findMany({ where: { adminId: s.account.id }, orderBy: { createdAt: "asc" }, select: { buildingId: true, builtIn: true } })).toEqual([
      { buildingId: s.home.id, builtIn: "tenant_rep" },
      { buildingId: s.away.id, builtIn: "mgmt_rep" },
      { buildingId, builtIn: "tenant_rep" },
    ]);
    // The first entry of the new building's log says that the account existed.
    expect(await auditEntries()).toEqual([
      auditEntry({ kind: "role_added", buildingId, actorRole: "system_admin", actorId: systemAdmin.id, subjectId: s.account.id, details: { role: { code: "tenant_rep" } } }),
    ]);
    // It is told of the building, and sent no password: it has one.
    expect(mail.sendRoleAddedEmail.mock.calls).toEqual([["organizer@example.test", "12 Third Court", "Tenant Rep"]]);
    expect(mail.sendTenantRepInvite).not.toHaveBeenCalled();
  });

  it("refuses a system admin's address: that account belongs to no building", async () => {
    await createAdmin("system_admin", null, { email: "other-system@example.test" });
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(apiRequest("/api/admin/system/onboard", { body: body("other-system@example.test") }));

    expect(response.status).toBe(409);
    expect(await prisma.building.count()).toBe(0);
    expect(await prisma.adminMembership.count()).toBe(0);
  });
});

describe("the role an admin acted or wrote in, in a record that outlives the role", () => {
  it("is the role it had in that building then, whatever it has now and wherever else", async () => {
    const s = await scene();
    await inAway(s);
    await createComment(apiRequest("/api/comments", { body: { postId: s.atAway.open.id, content: "Written as management" } }));
    // The tenant rep of that building makes the account a tenant rep there too.
    await prisma.adminMembership.updateMany({ where: { adminId: s.account.id, buildingId: s.away.id }, data: { builtIn: "tenant_rep" } });

    await inAway(s);
    const page = pageText(await PostPage(withId(s.atAway.open.id)));

    // The comment goes on saying it was written from the management side.
    expect(page).toContain("Olga Organizer (Mgmt Rep)");
    expect(page).not.toContain("Olga Organizer (Tenant Rep)");
  });

  it("is the name a defined role had when the entry was written, after the role is renamed and after it is removed", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id, { label: "4D" });
    const role = await createRole({ name: "Building Chair" });
    const chair = await createAdminWithRole(role, building.id, { name: "Cleo Chair" });
    const section = await createSection(building.id, { hasIssueTracking: true });
    const post = await createPost(section, { unitId: unit.id, title: "Broken buzzer", status: "reported" });
    const report = await createReport(building.id, { unitId: unit.id });
    await signInAsAdmin(chair);

    // Three records: an entry of the audit log, a mark on a report, a comment.
    await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { status: "fixed" } }), withId(post.id));
    await markReport(apiRequest("/api/reports/x", { method: "PATCH", body: { status: "resolved" } }), withId(report.id));
    await createComment(apiRequest("/api/comments", { body: { postId: post.id, content: "Fixed on Tuesday" } }));

    const records = async () => ({
      log: (await auditEntries()).map((entry) => entry.actorRole),
      mark: (await prisma.reportStatusChange.findMany()).map((change) => change.markedBy),
      comment: (await prisma.comment.findMany()).map((comment) => [comment.authorRole, comment.authorSide]),
    });
    const written = { log: ["Building Chair", "Building Chair"], mark: ["Building Chair"], comment: [["Building Chair", "tenant"]] };
    expect(await records()).toEqual(written);

    // Renamed, then taken away from its holder and removed: the records read as they did.
    await prisma.role.update({ where: { id: role.id }, data: { name: "Building President" } });
    expect(await records()).toEqual(written);
    await prisma.adminMembership.deleteMany({ where: { roleId: role.id } });
    await prisma.role.delete({ where: { id: role.id } });
    expect(await records()).toEqual(written);

    // And they are worded for a reader with the name the role had, never as a code.
    await signInAsUnit(unit);
    const log = await readAuditLog((await getSession())!);
    expect(log?.lines.map((line) => auditWording(line, appStrings).actor)).toEqual(["Building Chair", "Building Chair"]);
    expect(pageText(await PostPage(withId(post.id)))).toContain("Cleo Chair (Building Chair)");
    expect(pageText(await PostPrintPage(withId(post.id)))).toContain("Building Chair");
  });

  it("says so when a defined role was on the management side, wherever its comment is shown", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const post = await createPost(await createSection(building.id), { unitId: unit.id });
    const liaison = await createAdminWithRole(await createRole({ name: "Board Liaison", side: "management", permissions: ["comment"] }), building.id);
    await signInAsAdmin(liaison);
    await createComment(apiRequest("/api/comments", { body: { postId: post.id, content: "From the owner's office" } }));

    await signInAsUnit(unit);

    expect(pageText(await PostPage(withId(post.id)))).toContain("Board Liaison (management)");
    expect(pageText(await PostPrintPage(withId(post.id)))).toContain("Board Liaison (management)");
  });
});

describe("an account whose role is taken away in one building while it is signed in there", () => {
  it("is out of that building on its next request, and still in the other", async () => {
    const s = await scene();
    const awayToken = await inAway(s);
    const homeToken = await inHome(s);
    expect((await adminPosts()).status).toBe(200);

    // What the route that takes a role away does: the row goes, and the sessions in that building.
    await prisma.adminMembership.deleteMany({ where: { adminId: s.account.id, buildingId: s.home.id } });

    requestCookies.set(COOKIE_NAME, homeToken);
    expect(await getSession()).toBeNull();
    expect((await adminPosts()).status).toBe(401);
    expect((await updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body: { isPinned: true } }), withId(s.atHome.open.id))).status).toBe(401);
    requestCookies.set(COOKIE_NAME, awayToken);
    expect(await getSession()).toMatchObject({ buildingId: s.away.id, role: "mgmt_rep" });
    signOut();
  });
});
