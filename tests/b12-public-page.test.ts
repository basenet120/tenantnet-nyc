import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "@/app/admin/public-page/page";
import { PATCH as setStatus } from "@/app/api/admin/posts/[id]/route";
import { PUT } from "@/app/api/admin/public-page/route";
import PublicBuildingPage, { dynamic, generateMetadata } from "@/app/building/[slug]/page";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import { adminNavItems } from "@/components/admin-nav";
import { buildBreadcrumb } from "@/components/breadcrumb";
import { appStrings } from "@/i18n/strings";
import { prisma } from "@/lib/db";
import { permissionsFor, type Access } from "@/lib/permissions";
import { MIN_SHOWN, PUBLIC_PAGE_RATE_LIMIT, isCityLink, newYorkStart, publicSlugFor, readPublicPage } from "@/lib/public-page";
import { ACCESS_UNTIL_READ } from "@/lib/use-admin-context";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createComment, createPost, createRole, createSection, createUnit } from "./helpers/factories";
import { createLocalResource, createSkillListing } from "./helpers/mutual-aid";
import { NOT_FOUND, elementsNamed, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { createReport } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { accessFor } from "./helpers/viewers";

// Phase B12: the public page of a building, which anyone on the internet can read. What is
// on it, what never moves a number on it, who opens it, and that a closed one is gone.

// The middle of a month, at noon in New York: "yesterday" is the same month.
const NOON = new Date("2026-12-15T17:00:00Z");
const YESTERDAY = new Date("2026-12-14T17:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The numbers of a building are kept for a minute: after this they are counted again. */
const aMinuteLater = () => vi.setSystemTime(Date.now() + 61_000);

const SLUG = "12-elm-street-10027";
const at = (slug: string) => ({ params: Promise.resolve({ slug }) });
const visit = (slug = SLUG) => PublicBuildingPage(at(slug));
const change = (body: unknown) => PUT(apiRequest("/api/admin/public-page", { method: "PUT", body }));

/** A building with its page open, a section of each kind and a tenant rep. */
async function scene(overrides: Parameters<typeof createBuilding>[0] = {}) {
  const building = await createBuilding({ name: "Elm House", address: "12 Elm Street", totalUnits: 20, publicSlug: SLUG, ...overrides });
  const issues = await createSection(building.id, { hasIssueTracking: true });
  const unit = await createUnit(building.id);
  const other = await createUnit(building.id);
  const rep = await createAdmin("tenant_rep", building.id);
  return {
    building,
    issues,
    unit,
    other,
    rep,
    /** `count` issues a unit posted yesterday to the whole building. */
    async post(count: number, fields: Partial<Parameters<typeof createPost>[1]> = {}, section = issues) {
      const posts = [];
      for (let n = 0; n < count; n++) posts.push(await createPost(section, { unitId: unit.id, status: "reported", createdAt: YESTERDAY, ...fields }));
      return posts;
    },
  };
}

type Scene = Awaited<ReturnType<typeof scene>>;

/** Marks posts through the route the tenant rep uses, which is what records when it was done. */
async function mark(s: Scene, posts: { id: string }[], status: string) {
  await signInAsAdmin(s.rep);
  for (const { id } of posts) {
    const response = await setStatus(apiRequest(`/api/admin/posts/${id}`, { method: "PATCH", body: { status } }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(200);
  }
  signOut();
}

describe("a page that is closed", () => {
  it("is answered like one that was never there", async () => {
    await scene({ publicSlug: null });

    await expect(visit(SLUG)).rejects.toMatchObject(NOT_FOUND);
    await expect(visit("no-such-building-10001")).rejects.toMatchObject(NOT_FOUND);
    expect(await generateMetadata(at(SLUG))).toEqual({ title: "Page not found" });
    expect(await generateMetadata(at("no-such-building-10001"))).toEqual({ title: "Page not found" });
  });

  it("is what every building has until somebody opens one", async () => {
    const building = await createBuilding();
    expect(building.publicSlug).toBeNull();
  });

  it("is gone on the next request, although its numbers were counted a moment ago", async () => {
    const s = await scene();
    await s.post(6);
    expect(pageText(await visit())).toContain("Elm House");

    await signInAsAdmin(s.rep);
    expect((await change({ open: false })).status).toBe(200);
    signOut();

    await expect(visit()).rejects.toMatchObject(NOT_FOUND);
    expect(await readPublicPage(SLUG)).toBeNull();
  });

  it("is never stored by Next.js: the page is made for each request", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it("is not found by the building's id, nor by text that is no address, and that text is not looked up", async () => {
    const s = await scene();
    expect(await readPublicPage(s.building.id)).toBeNull();

    const lookup = vi.spyOn(prisma.building, "findFirst");
    for (const slug of ["", "12-ELM-street-10027", "a\0b", "../admin", "%", "é", "a".repeat(121), undefined, null, 3, ["12-elm-street-10027"], { not: null }]) {
      expect(await readPublicPage(slug)).toBeNull();
    }
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("the numbers", () => {
  it.each([
    [0, null],
    [1, null],
    [MIN_SHOWN - 1, null],
    [MIN_SHOWN, MIN_SHOWN],
    [12, 12],
  ])("with %i open issues: %s", async (count, shown) => {
    const s = await scene();
    await s.post(count);
    expect((await readPublicPage(SLUG))!.open).toBe(shown);
  });

  it("are the same page for no issue as for four: nothing says that the first was posted", async () => {
    const s = await scene();
    const none = renderToStaticMarkup((await visit()) as ReactNode);
    await s.post(4);
    aMinuteLater();

    expect(renderToStaticMarkup((await visit()) as ReactNode)).toBe(none);
    expect(none).toContain("Fewer than 5");
  });

  it("count as open what is reported, acknowledged or unresolved, and not what is fixed or has no status", async () => {
    const s = await scene();
    for (const status of ["reported", "acknowledged", "unresolved"] as const) await s.post(3, { status });
    await s.post(6, { status: "fixed" });
    await s.post(6, { status: null });

    expect(await readPublicPage(SLUG)).toMatchObject({ open: 9, fixedThisMonth: null });
  });

  it("move with an ordinary issue, a minute later at the most", async () => {
    const s = await scene();
    await s.post(7);
    expect((await readPublicPage(SLUG))!.open).toBe(7);

    const counting = vi.spyOn(prisma.post, "groupBy");
    await s.post(1);
    // Asked again at once, the page does not count again.
    expect((await readPublicPage(SLUG))!.open).toBe(7);
    expect(counting).not.toHaveBeenCalled();

    aMinuteLater();
    expect((await readPublicPage(SLUG))!.open).toBe(8);
  });

  // What management could not count, and what would say how organized the building is. Six
  // of each: enough to show in any number they reached.
  const sixTimes = async (add: () => Promise<unknown>) => {
    for (let n = 0; n < 6; n++) await add();
  };
  const MOVES_NOTHING: { what: string; add: (s: Scene) => Promise<unknown> }[] = [
    { what: "issues for the tenant rep only", add: (s) => s.post(6, { visibility: "admin_only" }) },
    { what: "posts to chosen units", add: async (s) => { for (const post of await s.post(6, { visibility: "units" })) await prisma.postRecipient.create({ data: { postId: post.id, unitId: s.other.id } }); } },
    { what: "drafts", add: (s) => s.post(6, { visibility: "draft" }) },
    { what: "issues in a tenant-only section", add: async (s) => s.post(6, {}, await createSection(s.building.id, { hasIssueTracking: true, tenantOnly: true })) },
    { what: "posts in a mutual-aid section", add: async (s) => s.post(6, {}, await createSection(s.building.id, { mutualAid: true, tenantOnly: true })) },
    { what: "posts in a section that tracks no issues", add: async (s) => s.post(6, {}, await createSection(s.building.id)) },
    { what: "posts an admin wrote", add: (s) => s.post(6, { unitId: null, adminId: s.rep.id }) },
    { what: "issues posted today", add: (s) => s.post(6, { createdAt: new Date("2026-12-15T05:00:00Z") }) },
    { what: "issues of another building", add: async () => { const other = await scene({ publicSlug: "another-1" }); await other.post(6); } },
    { what: "comments", add: async (s) => { const post = await prisma.post.findFirstOrThrow({ where: { sectionId: s.issues.id } }); await sixTimes(() => createComment(post.id, { unitId: s.unit.id })); } },
    { what: "units that register", add: (s) => sixTimes(() => createUnit(s.building.id)) },
    { what: "sent reports", add: (s) => sixTimes(() => createReport(s.building.id, { unitId: s.unit.id })) },
    { what: "admins, skills and local resources", add: async (s) => { await createAdmin("mgmt_rep", s.building.id); await createSkillListing(s.unit); await createLocalResource(s.building.id); } },
  ];

  it.each(MOVES_NOTHING)("do not move with $what", async ({ add }) => {
    const s = await scene();
    await mark(s, await s.post(7), "fixed");
    await s.post(7);
    const before = await readPublicPage(SLUG);
    expect(before).toMatchObject({ open: 7, fixedThisMonth: 7 });

    await add(s);
    aMinuteLater();

    expect(await readPublicPage(SLUG)).toEqual(before);
  });

  it("are the same when what management cannot count is marked fixed", async () => {
    const s = await scene();
    await mark(s, await s.post(5), "fixed");
    await mark(s, await s.post(6, { visibility: "admin_only" }), "fixed");
    await mark(s, await s.post(6, {}, await createSection(s.building.id, { hasIssueTracking: true, tenantOnly: true })), "fixed");

    expect((await readPublicPage(SLUG))!.fixedThisMonth).toBe(5);
  });

  it("are counted again when a month begins: last month's number is not shown under this month's name", async () => {
    const s = await scene();
    await mark(s, await s.post(7, { createdAt: new Date("2026-10-01T12:00:00Z") }), "fixed");
    // Twenty seconds before January begins in New York, and twenty seconds after.
    vi.setSystemTime(new Date("2027-01-01T04:59:40Z"));
    expect(await readPublicPage(SLUG)).toMatchObject({ fixedThisMonth: 7, month: new Date("2026-12-01T05:00:00Z") });
    vi.setSystemTime(new Date("2027-01-01T05:00:20Z"));
    expect(await readPublicPage(SLUG)).toMatchObject({ fixedThisMonth: null, month: new Date("2027-01-01T05:00:00Z") });
  });

  it("count as fixed this month what was marked fixed this month and still is", async () => {
    const s = await scene();
    const old = new Date("2026-10-01T12:00:00Z");
    const [earlier, stays, reopened, twice] = [await s.post(6, { createdAt: old }), await s.post(5, { createdAt: old }), await s.post(1), await s.post(1)];
    // An hour before December began in New York, which is already December in UTC.
    vi.setSystemTime(new Date("2026-12-01T04:00:00Z"));
    await mark(s, earlier, "fixed");
    vi.setSystemTime(new Date("2026-12-01T05:00:00Z"));
    await mark(s, stays, "fixed");
    vi.setSystemTime(NOON);
    await mark(s, reopened, "fixed");
    await mark(s, reopened, "unresolved");
    for (const status of ["fixed", "unresolved", "fixed"]) await mark(s, twice, status);
    // Something else done this month to an issue fixed before it.
    await signInAsAdmin(s.rep);
    await setStatus(apiRequest("/x", { method: "PATCH", body: { isPinned: true } }), { params: Promise.resolve({ id: earlier[0].id }) });
    signOut();

    expect((await readPublicPage(SLUG))!.fixedThisMonth).toBe(6);
  });

  it.each([
    ["day", "2026-12-15T17:00:00Z", "2026-12-15T05:00:00.000Z"],
    ["day", "2026-07-01T03:59:59Z", "2026-06-30T04:00:00.000Z"],
    ["month", "2026-07-01T03:59:59Z", "2026-06-01T04:00:00.000Z"],
    ["month", "2026-07-01T04:00:00Z", "2026-07-01T04:00:00.000Z"],
    ["month", "2027-01-01T04:59:59Z", "2026-12-01T05:00:00.000Z"],
    // The clocks change on 8 March and on 1 November 2026, after midnight.
    ["month", "2026-03-20T12:00:00Z", "2026-03-01T05:00:00.000Z"],
    ["month", "2026-11-20T12:00:00Z", "2026-11-01T04:00:00.000Z"],
    ["day", "2026-03-08T20:00:00Z", "2026-03-08T05:00:00.000Z"],
    ["day", "2026-11-01T20:00:00Z", "2026-11-01T04:00:00.000Z"],
  ] as const)("take the start of the %s at %s to be %s, New York time", (of, now, start) => {
    expect(newYorkStart(of, new Date(now)).toISOString()).toBe(start);
  });
});

describe("what a visitor receives", () => {
  /** A building whose every private text holds "Sealed", with everything there is to leak. */
  async function fullScene() {
    const s = await scene({
      managementCompany: "Sealed Realty",
      managementPhone: "212-555-0100",
      managementEmail: "sealed-management@example.test",
      replyEmail: "sealed-reply@example.test",
      amenities: ["Sealed laundry"],
      block: "7654",
      lot: "321",
      bin: "1098765",
    });
    await prisma.unit.update({
      where: { id: s.unit.id },
      data: { label: "77Sealed", firstName: "SealedFirst", lastName: "SealedLast", email: "sealed-tenant@example.test", username: "sealed_user", phone: "212-555-0111" },
    });
    await prisma.admin.update({ where: { id: s.rep.id }, data: { name: "Sealed Rep", email: "sealed-rep@example.test" } });
    await prisma.section.update({ where: { id: s.issues.id }, data: { name: "Sealed section", slug: "sealed-section", description: "Sealed description" } });
    const posts = await s.post(6, { title: "Sealed title", body: "Sealed body", titleEn: "Sealed title in English", isPinned: true });
    await createComment(posts[0].id, { unitId: s.unit.id, body: "Sealed comment" });
    await prisma.image.create({ data: { postId: posts[0].id, url: "https://example.test/sealed.jpg" } });
    await createReport(s.building.id, { unitId: s.unit.id, subject: "Sealed report", message: "Sealed message" });
    const records = [
      { recordType: "hpd_violations", url: "https://hpdonline.nyc.gov/hpdonline/building/1/violations", label: "Sealed label", description: "Sealed description" },
      { recordType: "custom", url: "https://sealed.nyc.gov/custom", label: "Sealed custom" },
      { recordType: "acris", url: "https://sealed.nyc.gov/typed", label: "Sealed typed", autoGenerated: false },
      { recordType: "zola", url: "https://elsewhere.example.test/", label: "Sealed, not the city's" },
    ] as const;
    for (const record of records) await prisma.buildingRecord.create({ data: { buildingId: s.building.id, ...record } });
    const other = await scene({ name: "Oak House", publicSlug: "oak", managementCompany: "Sealed Realty", managementEmail: "sealed-other@example.test" });
    await other.post(10, { title: "Sealed other title" });
    return { ...s, otherBuilding: other };
  }

  it("is this and nothing else", async () => {
    await fullScene();

    expect(await readPublicPage(SLUG)).toEqual({
      name: "Elm House",
      address: "12 Elm Street",
      borough: "manhattan",
      zip: "10027",
      units: 20,
      open: 6,
      fixedThisMonth: null,
      month: new Date("2026-12-01T05:00:00Z"),
      records: [{ type: "hpd_violations", url: "https://hpdonline.nyc.gov/hpdonline/building/1/violations" }],
      compared: [
        { slug: null, name: "Elm House", units: 20, open: 6, openPerTen: 3 },
        { slug: "oak", name: "Oak House", units: 20, open: 10, openPerTen: 5 },
      ],
    });
  });

  it("holds no title, text, unit, person, address of anyone, section or id, in the elements or in the HTML", async () => {
    await fullScene();
    const page = (await visit()) as ReactNode;
    const received = [JSON.stringify(page), pageText(page), renderToStaticMarkup(page), JSON.stringify(await generateMetadata(at(SLUG)))].join("\n");

    // It is the page, and not an empty one.
    for (const shown of ["Elm House", "12 Elm Street, Manhattan, NY 10027", "20 apartments", "December 2026", "Oak House", "hpdonline.nyc.gov"]) expect(received).toContain(shown);

    expect(received.toLowerCase()).not.toContain("sealed");
    expect(received).not.toMatch(/@|212-555|elsewhere/);
    for (const [key, row] of await everyRow()) {
      expect(received, key).not.toContain(String(row.id));
    }
    // Nor the numbers that identify the lot, which nobody chose to show.
    for (const number of ["7654", "321", "1098765"]) expect(received).not.toContain(number);
  });

  it("is made from rows that hold none of it either, but for the ids the numbers are counted by", async () => {
    await fullScene();
    const read = await rowsReadBy(() => visit());

    expect(read).toContain("Elm House");
    expect(read.toLowerCase()).not.toContain("sealed");
    expect(read).not.toMatch(/@|212-555/);
  });

  it("is the same for whoever is signed in", async () => {
    const s = await fullScene();
    const html = async () => renderToStaticMarkup((await visit()) as ReactNode);
    const signedOut = await html();
    const systemAdmin = await createAdmin("system_admin", null);

    for (const signIn of [
      () => signInAsUnit(s.unit),
      () => signInAsAdmin(s.rep),
      async () => signInAsAdmin(await createAdmin("mgmt_rep", s.building.id)),
      () => signInAsAdmin(systemAdmin, s.building.id),
      () => signInAsAdmin(systemAdmin, null),
      () => signInAsAdmin(s.otherBuilding.rep),
    ]) {
      await signIn();
      expect(await html()).toBe(signedOut);
    }
  });

  it("asks search engines not to list it, and leaves the preview other sites keep of a link as the site's own", async () => {
    await scene();
    const metadata = await generateMetadata(at(SLUG));

    expect(metadata).toEqual({ title: "Elm House", description: appStrings.public_description, robots: { index: false, follow: false, noarchive: true } });
  });

  it("links out without telling the other site who sent the visitor", async () => {
    await fullScene();
    const links = renderToStaticMarkup((await visit()) as ReactNode).match(/<a [^>]*href="https:[^>]*>/g) ?? [];
    expect(links).toHaveLength(1);
    for (const link of links) expect(link).toContain('rel="noopener noreferrer"');
  });

  it.each([
    ["https://hpdonline.nyc.gov/x", true],
    ["https://nyc.gov/", true],
    ["http://hpdonline.nyc.gov/x", false],
    ["https://nyc.gov.example.test/", false],
    ["https://examplenyc.gov/", false],
    ["https://nyc.gov@example.test/", false],
    ["https://user@hpdonline.nyc.gov/", false],
    ["https://hpdonline.nyc.gov:8443/", false],
    ["javascript:alert(1)//.nyc.gov", false],
    ["hpdonline.nyc.gov", false],
    ["", false],
  ])("takes %s for a link to the city: %s", (url, isOne) => {
    expect(isCityLink(url)).toBe(isOne);
  });
});

describe("the comparison", () => {
  const names = async () => (await readPublicPage(SLUG))!.compared.map((building) => building.name);

  it.each([
    ["Acme Realty", "Acme Realty", true],
    ["Acme Realty", "  acme   REALTY\t", true],
    ["Acme Realty", "Acme Realty LLC", false],
    ["Acme Realty", "Acme-Realty", false],
    ["Acme Realty", "AcmeRealty", false],
    ["Acme Realty", null, false],
    ["", "", false],
    ["   ", "", false],
    [null, null, false],
    ["N/A", "n/a", false],
    ["Unknown", "unknown", false],
    ["self-managed", "Self-Managed", false],
  ])("of %j with %j: %s", async (own, theirs, together) => {
    await scene({ managementCompany: own });
    await scene({ name: "Oak House", publicSlug: "oak", managementCompany: theirs });

    expect(await names()).toEqual(together ? ["Elm House", "Oak House"] : []);
  });

  it("gives no sign of a building that has not opened its page: not a name, not a count, not a number that moves", async () => {
    const s = await scene({ managementCompany: "Acme" });
    await s.post(6);
    const open = await scene({ name: "Oak House", publicSlug: "oak", managementCompany: "Acme" });
    await open.post(8);
    const before = renderToStaticMarkup((await visit()) as ReactNode);

    const closed = await scene({ name: "Birch House", publicSlug: null, managementCompany: "Acme" });
    await closed.post(9);
    aMinuteLater();
    expect(renderToStaticMarkup((await visit()) as ReactNode)).toBe(before);

    // Control: once it opens, it is there.
    await prisma.building.update({ where: { id: closed.building.id }, data: { publicSlug: "birch" } });
    expect(await names()).toEqual(["Birch House", "Elm House", "Oak House"]);
  });

  it("drops a building on the next request after its page is closed", async () => {
    await scene({ managementCompany: "Acme" });
    const other = await scene({ name: "Oak House", publicSlug: "oak", managementCompany: "Acme" });
    expect(await names()).toEqual(["Elm House", "Oak House"]);

    await signInAsAdmin(other.rep);
    await change({ open: false });
    signOut();

    expect(await names()).toEqual([]);
  });

  it("gives no rate where it gives no number, and leaves out a building too small for a page", async () => {
    const s = await scene({ managementCompany: "Acme", totalUnits: 30 });
    await s.post(7);
    const few = await scene({ name: "Oak House", publicSlug: "oak", managementCompany: "Acme" });
    await few.post(4);
    await scene({ name: "Tiny House", publicSlug: "tiny", managementCompany: "Acme", totalUnits: 4 });

    expect((await readPublicPage(SLUG))!.compared).toEqual([
      { slug: null, name: "Elm House", units: 30, open: 7, openPerTen: 2.3 },
      { slug: "oak", name: "Oak House", units: 20, open: null, openPerTen: null },
    ]);
  });
});

describe("PUT /api/admin/public-page", () => {
  it("opens the page, once, and says so in the building's log", async () => {
    const s = await scene({ publicSlug: null });
    await signInAsAdmin(s.rep);

    const response = await change({ open: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ slug: SLUG });
    expect(await readPublicPage(SLUG)).not.toBeNull();
    const by = { buildingId: s.building.id, actorRole: "tenant_rep", actorId: s.rep.id };
    expect(await auditEntries()).toEqual([auditEntry({ kind: "public_page_opened", ...by })]);

    // Open already: nothing changes, and nothing is recorded.
    const before = await everyRow();
    expect(await (await change({ open: true })).json()).toEqual({ slug: SLUG });
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    vi.setSystemTime(Date.now() + 1000);
    expect(await (await change({ open: false })).json()).toEqual({ slug: null });
    expect(await auditEntries()).toEqual([auditEntry({ kind: "public_page_opened", ...by }), auditEntry({ kind: "public_page_closed", ...by })]);
    const closed = await everyRow();
    expect((await change({ open: false })).status).toBe(200);
    expect(rowsChanged(closed, await everyRow())).toEqual([]);

    // Opened again, it is where it was: a link somebody has works again.
    expect(await (await change({ open: true })).json()).toEqual({ slug: SLUG });
  });

  it("is read by a tenant in the log as what it is", async () => {
    const s = await scene({ publicSlug: null });
    await signInAsAdmin(s.rep);
    await change({ open: true });
    await change({ open: false });
    await signInAsUnit(s.unit);

    const text = pageText(await AuditLogPage({ searchParams: Promise.resolve({}) }));
    expect(text).toContain("Opened the building's public page: anyone on the internet can read it");
    expect(text).toContain("Closed the building's public page");
  });

  it("gives a second building at the same street address an address of its own", async () => {
    await scene();
    const twin = await scene({ publicSlug: null });
    await signInAsAdmin(twin.rep);

    const { slug } = await (await change({ open: true })).json();
    expect(slug).toMatch(new RegExp(`^${SLUG}-[0-9a-f]{8}$`));
    expect(await auditEntries()).toHaveLength(1);
  });

  it("refuses a building of fewer than five apartments, whose page would not be shown either", async () => {
    const s = await scene({ publicSlug: null, totalUnits: 4 });
    await signInAsAdmin(s.rep);
    const before = await everyRow();
    expect((await change({ open: true })).status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);

    await prisma.building.update({ where: { id: s.building.id }, data: { publicSlug: SLUG } });
    expect(await readPublicPage(SLUG)).toBeNull();
  });

  // Who is answered how, by the route and by the page where it is done.
  const NOT_OFFERED = NOT_FOUND;
  const EVERYTHING_BUT = permissionsFor("tenant").filter((permission) => permission !== "public_page");
  const VISITORS: { who: string; signIn: (s: Scene) => Promise<unknown>; status: number; page: object | null }[] = [
    { who: "nobody", signIn: async () => signOut(), status: 401, page: redirectTo("/admin/login") },
    { who: "a unit", signIn: (s) => signInAsUnit(s.unit), status: 401, page: redirectTo("/admin/login") },
    { who: "the tenant rep", signIn: (s) => signInAsAdmin(s.rep), status: 200, page: null },
    { who: "a management rep", signIn: async (s) => signInAsAdmin(await createAdmin("mgmt_rep", s.building.id)), status: 403, page: NOT_OFFERED },
    { who: "a role that holds public_page and nothing else", signIn: async (s) => signInAsAdmin(await createAdminWithRole(await createRole({ permissions: ["public_page"] }), s.building.id)), status: 200, page: null },
    { who: "a role that holds everything else", signIn: async (s) => signInAsAdmin(await createAdminWithRole(await createRole({ permissions: EVERYTHING_BUT }), s.building.id)), status: 403, page: NOT_OFFERED },
    { who: "a role on the management side", signIn: async (s) => signInAsAdmin(await createAdminWithRole(await createRole({ side: "management", permissions: ["comment"] }), s.building.id)), status: 403, page: NOT_OFFERED },
    { who: "a system admin who has entered the building", signIn: async (s) => signInAsAdmin(await createAdmin("system_admin", null), s.building.id), status: 200, page: null },
    { who: "a system admin who has entered none", signIn: async () => signInAsAdmin(await createAdmin("system_admin", null), null), status: 400, page: redirectTo("/admin/system") },
  ];

  it.each(VISITORS)("answers $who with $status, both ways", async ({ signIn, status, page }) => {
    for (const publicSlug of [null, SLUG]) {
      const s = await scene({ publicSlug });
      await signIn(s);
      if (page) await expect(SettingsPage()).rejects.toMatchObject(page);
      else expect(pageText(await SettingsPage())).toContain("Elm House");

      const before = await everyRow();
      expect((await change({ open: publicSlug === null })).status).toBe(status);
      const changed = rowsChanged(before, await everyRow()).map((each) => `${each.table} ${each.change}`);
      expect(changed.sort()).toEqual(status === 200 ? ["audit_log added", "buildings changed"] : []);
      await prisma.building.deleteMany();
    }
  });

  it.each([[null], [{}], [{ open: "true" }], [{ open: 1 }], [{ open: null }], [[true]], ["open"]])("refuses %j", async (body) => {
    const s = await scene({ publicSlug: null });
    await signInAsAdmin(s.rep);
    const before = await everyRow();
    expect((await change(body)).status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("limits how often an account opens it, and never keeps anyone from closing it", async () => {
    const s = await scene({ publicSlug: null });
    await signInAsAdmin(s.rep);
    for (let n = 0; n < PUBLIC_PAGE_RATE_LIMIT.limit; n++) expect((await change({ open: true })).status).toBe(200);

    const refused = await change({ open: true });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await change({ open: false })).status).toBe(200);
    expect(await readPublicPage(SLUG)).toBeNull();
  });

  describe("when the entry in the log cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);

    it.each([[true], [false]])("changes nothing (open: %s)", async (open) => {
      const s = await scene({ publicSlug: open ? null : SLUG });
      await signInAsAdmin(s.rep);
      const before = await everyRow();
      await expect(change({ open })).rejects.toThrow();
      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });
});

describe("the page where it is opened", () => {
  it("shows exactly what will be public before it is", async () => {
    const s = await scene({ publicSlug: null, managementCompany: "Acme" });
    await s.post(6);
    const other = await scene({ name: "Oak House", publicSlug: "oak", managementCompany: "Acme" });
    await other.post(7);
    await signInAsAdmin(s.rep);

    const settings = await SettingsPage();
    const [preview] = elementsNamed(settings, "PublicBuilding");
    expect(elementsNamed(settings, "PublicPageSwitch")).toEqual([{ open: false }]);
    expect(pageText(settings)).toContain("recorded as “Acme”");

    await change({ open: true });
    signOut();
    const [shown] = elementsNamed(await visit(), "PublicBuilding");
    expect(preview.page).toEqual(shown.page);
    expect(preview.page).toMatchObject({ open: 6, compared: [{ name: "Elm House" }, { name: "Oak House" }] });
  });

  it("offers a building that is too small nothing to open", async () => {
    const s = await scene({ publicSlug: null, totalUnits: 4 });
    await signInAsAdmin(s.rep);
    const settings = await SettingsPage();
    expect(elementsNamed(settings, "PublicPageSwitch")).toEqual([]);
    expect(pageText(settings)).toContain("fewer than 5 apartments");
  });

  it("does not say that a building is compared by a name that is none", async () => {
    const s = await scene({ managementCompany: "N/A" });
    await signInAsAdmin(s.rep);
    expect(pageText(await SettingsPage())).toContain("compared with no other");
  });
});

// The links to the pages, and the line that tells the tenants their building has one.
describe("the way to the page", () => {
  it("is on the dashboard of the tenant side while the page is open, and on no management rep's", async () => {
    const s = await scene();
    const notices = async () => elementsNamed(await DashboardPage(), "PublicPageNotice").map((props) => props.slug);
    await signInAsUnit(s.unit);
    expect(await notices()).toEqual([SLUG]);
    await signInAsAdmin(s.rep);
    expect(await notices()).toEqual([SLUG]);
    await signInAsAdmin(await createAdmin("mgmt_rep", s.building.id));
    expect(await notices()).toEqual([]);

    await prisma.building.update({ where: { id: s.building.id }, data: { publicSlug: null } });
    await signInAsUnit(s.unit);
    expect(await notices()).toEqual([]);
  });

  it("is in the navigation of whoever may open it, and not before the browser knows who is looking", () => {
    const hrefs = (access: Access) => adminNavItems(access).map((item) => item.href);
    expect(hrefs(accessFor("tenant_rep"))).toContain("/admin/public-page");
    expect(hrefs(accessFor("mgmt_rep"))).not.toContain("/admin/public-page");
    expect(hrefs(ACCESS_UNTIL_READ)).not.toContain("/admin/public-page");
  });

  it("is named by the breadcrumb, which offers a visitor of the public page no dashboard", () => {
    const t = (key: string) => key;
    expect(buildBreadcrumb(`/building/${SLUG}`, t).map((segment) => segment.href)).toEqual(["/", `/building/${SLUG}`]);
    expect(buildBreadcrumb("/admin/public-page", t).at(-1)).toEqual({ href: "/admin/public-page", label: "breadcrumb_public_page" });
  });
});

describe("the address of a page", () => {
  it.each([
    [{ address: "449 West 125th Street", zip: "10027" }, "449-west-125th-street-10027"],
    [{ address: "  12½ Peña Pl.,  #3 ", zip: "10001" }, "121-2-pena-pl-3-10001"],
    [{ address: "東街", zip: "" }, "building"],
  ])("of %j is %s", (building, slug) => {
    expect(publicSlugFor(building)).toBe(slug);
  });

  it("is always one the page accepts", () => {
    const slug = publicSlugFor({ address: "x ".repeat(300), zip: "10001" });
    expect(`${slug}-12345678`.length).toBeLessThanOrEqual(120);
    expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});
