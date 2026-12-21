import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import AdminDashboardPage from "@/app/admin/page";
import { PATCH as threadRoute } from "@/app/api/admin/reports/[id]/thread/route";
import { PATCH as markRoute } from "@/app/api/reports/[id]/route";
import AuditLogPage from "@/app/audit-log/page";
import DashboardPage from "@/app/dashboard/page";
import ReportPage from "@/app/reports/[id]/page";
import ReportsPage from "@/app/reports/page";
import { appStrings } from "@/i18n/strings";
import { auditWording, readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { listReports, readReport, reportVisibilityWhere } from "@/lib/reports";
import { acceptAuditEntries, auditEntries as recorded, auditEntry as entry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { NOT_FOUND, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { createReport, createReportThread } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Who may see a sent report, and who may mark it or put it in a thread: the unit that sent
// it, the tenant rep, and a system admin who has entered the building. Nobody else is told
// that it exists. What the tracking adds is in report-tracking.test.ts; another building's
// reports are in reports-cross-building.test.ts.

const MINE = "No heat in 3B since Monday";
const NEIGHBOURS = "Leak under the sink in 4C";
const REPS = "Intercom broken for the whole building";

/**
 * One building: units 3B and 4C, each with a report of its own, a tenant rep with a third,
 * a management rep, and a system admin who belongs to none. A second building beside it.
 */
async function oneBuilding() {
  const building = await createBuilding({ name: "Home House" });
  const unitA = await createUnit(building.id, { label: "3B", firstName: "Adalheid", email: "adalheid@example.test" });
  const unitB = await createUnit(building.id, { label: "4C" });
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: "rep@example.test", name: "Robin Rep" });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: "manager@example.test" });
  const systemAdmin = await createAdmin("system_admin", null);
  const mine = await createReport(building.id, { unitId: unitA.id, subject: MINE, message: "It is 52 degrees in the bedroom.", recipient: "landlord@example.test", copyToSender: true });
  const neighbours = await createReport(building.id, { unitId: unitB.id, subject: NEIGHBOURS });
  const reps = await createReport(building.id, { adminId: tenantRep.id, senderRole: "tenant_rep", subject: REPS });

  const elsewhere = await createBuilding({ name: "Elsewhere" });
  const elsewhereUnit = await createUnit(elsewhere.id, { label: "3B" });
  const elsewhereRep = await createAdmin("tenant_rep", elsewhere.id);

  return { building, unitA, unitB, tenantRep, mgmtRep, systemAdmin, mine, neighbours, reps, elsewhere, elsewhereUnit, elsewhereRep };
}

type Fixture = Awaited<ReturnType<typeof oneBuilding>>;

/** Everyone who might ask about unit 3B's report, and whether they may see it. */
const VIEWERS: { who: string; signIn: (f: Fixture) => Promise<unknown>; sees: boolean }[] = [
  { who: "the unit that sent it", signIn: (f) => signInAsUnit(f.unitA), sees: true },
  { who: "another unit of the building", signIn: (f) => signInAsUnit(f.unitB), sees: false },
  { who: "the tenant rep", signIn: (f) => signInAsAdmin(f.tenantRep), sees: true },
  { who: "a management rep", signIn: (f) => signInAsAdmin(f.mgmtRep), sees: false },
  { who: "a system admin who has entered the building", signIn: (f) => signInAsAdmin(f.systemAdmin, f.building.id), sees: true },
  { who: "a system admin who has entered no building", signIn: (f) => signInAsAdmin(f.systemAdmin), sees: false },
  { who: "a system admin who has entered another building", signIn: (f) => signInAsAdmin(f.systemAdmin, f.elsewhere.id), sees: false },
  { who: "a unit of another building", signIn: (f) => signInAsUnit(f.elsewhereUnit), sees: false },
  { who: "the tenant rep of another building", signIn: (f) => signInAsAdmin(f.elsewhereRep), sees: false },
];

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const reportPage = (id: string) => ReportPage(withId(id));
const mark = (id: string, body: unknown = { status: "replied" }) => markRoute(apiRequest("/api/reports/x", { method: "PATCH", body }), withId(id));
const thread = (id: string, body: unknown) => threadRoute(apiRequest("/api/admin/reports/x/thread", { method: "PATCH", body }), withId(id));

/** Does the request and says which rows it changed. */
async function changesMadeBy(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { response, changes: rowsChanged(before, await everyRow()) };
}

const statusOf = async (id: string) => (await prisma.report.findUniqueOrThrow({ where: { id } })).status;
const historyOf = (reportId: string) => prisma.reportStatusChange.findMany({ where: { reportId }, orderBy: { createdAt: "asc" }, select: { from: true, to: true, markedBy: true } });

describe.each(VIEWERS)("a unit's sent report, for $who", ({ signIn, sees }) => {
  it(sees ? "is read with its text and its timeline" : "is not there", async () => {
    const f = await oneBuilding();
    await signIn(f);

    const report = await readReport((await getSession())!, f.mine.id);

    if (!sees) return expect(report).toBeNull();
    expect(report).toMatchObject({
      id: f.mine.id,
      subject: MINE,
      message: "It is 52 degrees in the bedroom.",
      recipient: "landlord@example.test",
      status: "sent",
      sender: { unit: "3B" },
      copies: { sender: true, tenantRep: false },
    });
    expect(report!.timeline).toEqual([{ kind: "sent", at: f.mine.createdAt }]);
  });

  it(sees ? "has a page" : "has no page: the address answers as one that never existed", async () => {
    const f = await oneBuilding();
    await signIn(f);

    if (!sees) return expect(reportPage(f.mine.id)).rejects.toMatchObject(NOT_FOUND);
    const text = pageText(await reportPage(f.mine.id));
    expect(text).toContain(MINE);
    expect(text).toContain("It is 52 degrees in the bedroom.");
    expect(text).toContain("landlord@example.test");
  });

  it(sees ? "can be marked" : "cannot be marked, and the attempt changes nothing", async () => {
    const f = await oneBuilding();
    await signIn(f);

    const { response, changes } = await changesMadeBy(() => mark(f.mine.id));

    if (sees) {
      expect(response.status).toBe(200);
      return expect(await statusOf(f.mine.id)).toBe("replied");
    }
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Report not found" });
    expect(changes).toEqual([]);
  });
});

describe("reportVisibilityWhere", () => {
  it("gives a viewer with a role it does not know, or an admin without a building, nothing", async () => {
    const f = await oneBuilding();
    const count = (viewer: Parameters<typeof reportVisibilityWhere>[0]) => prisma.report.count({ where: reportVisibilityWhere(viewer) });

    expect(await count({ type: "admin", role: "tenant_rep", buildingId: f.building.id })).toBe(3);
    expect(await count({ type: "admin", role: "tenant_rep", buildingId: null })).toBe(0);
    expect(await count({ type: "admin", role: "system_admin", buildingId: null })).toBe(0);
    expect(await count({ type: "admin", role: "mgmt_rep", buildingId: f.building.id })).toBe(0);
    expect(await count({ type: "admin", role: "board_member" as never, buildingId: f.building.id })).toBe(0);
    expect(await count({ type: "unit", unitId: f.unitA.id, buildingId: f.building.id, since: f.unitA.qrTokenCreatedAt })).toBe(1);
    // A unit id from one building and a building id from another match nothing.
    expect(await count({ type: "unit", unitId: f.unitA.id, buildingId: f.elsewhere.id, since: f.unitA.qrTokenCreatedAt })).toBe(0);
  });
});

describe("the list of sent reports", () => {
  it("shows a unit its own reports, and reads no other from the database", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const text = pageText(await ReportsPage());
    const rows = await rowsReadBy(() => ReportsPage());

    expect(text).toContain(MINE);
    for (const other of [NEIGHBOURS, REPS]) {
      expect(text).not.toContain(other);
      expect(rows).not.toContain(other);
    }
    expect(rows).not.toContain(f.neighbours.id);
  });

  it("is the whole building's inbox for the tenant rep, with who sent each report", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    const text = pageText(await ReportsPage());

    for (const subject of [MINE, NEIGHBOURS, REPS]) expect(text).toContain(subject);
    expect(text).toContain("3B");
    expect(text).toContain("4C");
  });

  it("is the same inbox for a system admin who has entered the building", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin, f.building.id);

    expect((await listReports((await getSession())!)).map((report) => report.subject).sort()).toEqual([MINE, NEIGHBOURS, REPS].sort());
  });

  it("sends a system admin who has entered no building to the system pages, with no report read", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin);

    await expect(ReportsPage()).rejects.toMatchObject(redirectTo("/admin/system"));
    expect(await listReports((await getSession())!)).toEqual([]);
  });

  it("does not exist for a management rep", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.mgmtRep);

    await expect(ReportsPage()).rejects.toMatchObject(NOT_FOUND);
    expect(await listReports((await getSession())!)).toEqual([]);
  });

  it("sends a visitor who is not signed in to the landing page", async () => {
    const f = await oneBuilding();

    await expect(ReportsPage()).rejects.toMatchObject(redirectTo("/"));
    await expect(reportPage(f.mine.id)).rejects.toMatchObject(redirectTo("/"));
  });

  it("shows the tenant rep the threads, and a unit none of them", async () => {
    const f = await oneBuilding();
    const intercom = await createReportThread(f.building.id, "Intercom, all winter");
    await prisma.report.updateMany({ where: { id: { in: [f.mine.id, f.reps.id] } }, data: { threadId: intercom.id } });

    await signInAsAdmin(f.tenantRep);
    expect(pageText(await ReportsPage())).toContain("Intercom, all winter");
    expect((await readReport((await getSession())!, f.mine.id))!.thread).toEqual({ id: intercom.id, title: "Intercom, all winter" });

    // The thread holds another sender's report. The unit is told nothing of it: not its
    // name, not that its own report is in one.
    await signInAsUnit(f.unitA);
    expect(pageText(await ReportsPage())).not.toContain("Intercom, all winter");
    expect(pageText(await reportPage(f.mine.id))).not.toContain("Intercom, all winter");
    expect(await rowsReadBy(() => ReportsPage())).not.toContain("Intercom, all winter");
    expect(await rowsReadBy(() => reportPage(f.mine.id))).not.toContain("Intercom, all winter");
    expect((await readReport((await getSession())!, f.mine.id))!.thread).toBeNull();
  });
});

describe("a management rep", () => {
  it("is shown no report, no count of reports and no link to them on the pages it can open", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.mgmtRep);

    for (const page of [() => DashboardPage(), () => AdminDashboardPage()]) {
      const text = pageText(await page());
      const rows = await rowsReadBy(page);
      for (const trace of [MINE, NEIGHBOURS, REPS, f.mine.id, "/reports"]) {
        expect(text).not.toContain(trace);
        expect(rows).not.toContain(trace);
      }
    }
  });

  it("cannot read the log in which the tenant rep's handling of reports is recorded", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);
    await mark(f.mine.id);

    await signInAsAdmin(f.mgmtRep);

    expect(await readAuditLog((await getSession())!)).toBeNull();
    await expect(AuditLogPage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject(NOT_FOUND);
  });
});

describe("PATCH /api/reports/[id]", () => {
  it("is refused without a session", async () => {
    const f = await oneBuilding();

    const { response, changes } = await changesMadeBy(() => mark(f.mine.id));

    expect(response.status).toBe(401);
    expect(changes).toEqual([]);
  });

  it("marks a unit's own report, on the report's timeline and not in the admin log", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const response = await mark(f.mine.id, { status: "replied" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "replied" });
    expect(await historyOf(f.mine.id)).toEqual([{ from: "sent", to: "replied", markedBy: "unit" }]);
    // The log is of what admins do. A unit marking its own report is on the report itself.
    expect(await recorded()).toEqual([]);
    const timeline = (await readReport((await getSession())!, f.mine.id))!.timeline;
    expect(timeline.map(({ kind }) => kind)).toEqual(["sent", "status"]);
    expect(timeline[1]).toMatchObject({ kind: "status", from: "sent", to: "replied", by: "unit" });
  });

  it.each(["replied", "resolved", "unresolved"] as const)("takes %s from the sender", async (status) => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    expect((await mark(f.mine.id, { status })).status).toBe(200);
    expect(await statusOf(f.mine.id)).toBe(status);
  });

  it("records the tenant rep's mark in the admin log, with details for the sender's unit only", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    await mark(f.mine.id, { status: "resolved" });

    expect(await historyOf(f.mine.id)).toEqual([{ from: "sent", to: "resolved", markedBy: "tenant_rep" }]);
    expect(await recorded()).toEqual([
      entry({
        kind: "report_status_changed",
        buildingId: f.building.id,
        actorRole: "tenant_rep",
        actorId: f.tenantRep.id,
        unitId: f.unitA.id,
        subjectId: f.mine.id,
        restricted: true,
        details: { sender: { unit: "3B" }, from: { code: "sent" }, to: { code: "resolved" } },
      }),
    ]);
  });

  it("records a system admin's mark under its own role, and a mark on an admin's report under that admin's role", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin, f.building.id);

    await mark(f.reps.id, { status: "unresolved" });

    expect(await historyOf(f.reps.id)).toEqual([{ from: "sent", to: "unresolved", markedBy: "system_admin" }]);
    expect(await recorded()).toEqual([
      entry({
        kind: "report_status_changed",
        buildingId: f.building.id,
        actorRole: "system_admin",
        actorId: f.systemAdmin.id,
        subjectId: f.reps.id,
        restricted: true,
        details: { sender: { code: "tenant_rep" }, from: { code: "sent" }, to: { code: "unresolved" } },
      }),
    ]);
  });

  it("tells the readers of the log that a report was marked, and only the sender's unit and the tenant rep whose and how", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);
    await mark(f.mine.id, { status: "replied" });
    const lineFor = async () => (await readAuditLog((await getSession())!))!.lines[0];

    const forTheRep = await lineFor();
    expect(auditWording(forTheRep, appStrings)).toEqual({ actor: "Tenant rep", action: "Changed the status of a sent report", detail: "Report by Unit 3B: from Sent to Replied" });

    await signInAsUnit(f.unitA);
    expect((await lineFor()).details).toEqual(forTheRep.details);

    await signInAsUnit(f.unitB);
    const forTheNeighbour = await lineFor();
    expect(forTheNeighbour).toMatchObject({ kind: "report_status_changed", details: null, post: null });
    expect(JSON.stringify(forTheNeighbour)).not.toContain("3B");
    // Nothing of the report is in the entry for anyone: not its subject, not its recipient.
    expect(JSON.stringify(await recorded())).not.toContain("heat");
    expect(JSON.stringify(await recorded())).not.toContain("landlord@example.test");
  });

  it("neither records nor adds to the timeline when the status is already what was asked", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);
    await mark(f.mine.id, { status: "replied" });

    const { response, changes } = await changesMadeBy(() => mark(f.mine.id, { status: "replied" }));

    expect(response.status).toBe(200);
    expect(changes).toEqual([]);
  });

  it("takes a mark back: the report is waiting again, and the timeline keeps both steps", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);
    await mark(f.mine.id, { status: "replied" });

    const response = await mark(f.mine.id, { status: "sent" });

    expect(await response.json()).toEqual({ status: "sent" });
    expect(await historyOf(f.mine.id)).toEqual([
      { from: "sent", to: "replied", markedBy: "unit" },
      { from: "replied", to: "sent", markedBy: "unit" },
    ]);
  });

  it.each([
    ["a status only the tracking sets", { status: "opened" }],
    ["a status that does not exist", { status: "banana" }],
    ["a status that is not text", { status: ["replied"] }],
    ["no status", {}],
    ["a body that is not an object", "replied"],
  ])("refuses %s, and changes nothing", async (_, body) => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const { response, changes } = await changesMadeBy(() => mark(f.mine.id, body));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it("refuses a body that is not JSON", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    expect((await markRoute(apiRequest("/api/reports/x", { method: "PATCH" }), withId(f.mine.id))).status).toBe(400);
  });

  it("takes sixty marks an hour from one account, and no more", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);
    for (let n = 0; n < 60; n++) {
      expect((await mark(f.mine.id, { status: n % 2 ? "resolved" : "replied" })).status).toBe(200);
    }

    const blocked = await mark(f.mine.id, { status: "unresolved" });

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await statusOf(f.mine.id)).toBe("resolved");
    // Another account has its own allowance.
    await signInAsAdmin(f.tenantRep);
    expect((await mark(f.mine.id, { status: "unresolved" })).status).toBe(200);
  });
});

describe("PATCH /api/admin/reports/[id]/thread", () => {
  const threadOf = async (id: string) => (await prisma.report.findUniqueOrThrow({ where: { id } })).threadId;
  const byTheRep = (f: Fixture) => ({ buildingId: f.building.id, actorRole: "tenant_rep", actorId: f.tenantRep.id, restricted: true });

  it("starts a thread with a report, and records it without the thread's name", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    const response = await thread(f.mine.id, { title: "  Intercom, all winter " });

    expect(response.status).toBe(200);
    const created = await prisma.reportThread.findFirstOrThrow();
    expect(created).toMatchObject({ buildingId: f.building.id, title: "Intercom, all winter" });
    expect(await response.json()).toEqual({ threadId: created.id });
    expect(await threadOf(f.mine.id)).toBe(created.id);
    expect(await recorded()).toEqual([
      entry({ ...byTheRep(f), kind: "report_threaded", unitId: f.unitA.id, subjectId: f.mine.id, details: { sender: { unit: "3B" } } }),
    ]);
  });

  it("adds a second report to the thread, moves one to another thread, and takes one out", async () => {
    const f = await oneBuilding();
    const intercom = await createReportThread(f.building.id, "Intercom");
    const heat = await createReportThread(f.building.id, "Heat");
    await prisma.report.update({ where: { id: f.reps.id }, data: { threadId: intercom.id } });
    await signInAsAdmin(f.tenantRep);

    expect((await thread(f.mine.id, { threadId: intercom.id })).status).toBe(200);
    expect(await threadOf(f.mine.id)).toBe(intercom.id);

    expect((await thread(f.mine.id, { threadId: heat.id })).status).toBe(200);
    expect(await threadOf(f.mine.id)).toBe(heat.id);

    const out = await thread(f.mine.id, { threadId: null });
    expect(await out.json()).toEqual({ threadId: null });
    expect(await threadOf(f.mine.id)).toBeNull();

    const about3B = { ...byTheRep(f), unitId: f.unitA.id, subjectId: f.mine.id, details: { sender: { unit: "3B" } } };
    expect(await recorded()).toEqual([
      entry({ ...about3B, kind: "report_threaded" }),
      entry({ ...about3B, kind: "report_threaded" }),
      entry({ ...about3B, kind: "report_unthreaded" }),
    ]);
    // "Heat" was left with no report and is gone; "Intercom" still holds the rep's.
    expect((await prisma.reportThread.findMany()).map(({ title }) => title)).toEqual(["Intercom"]);
  });

  it("records nothing when the report is already where it was asked to be", async () => {
    const f = await oneBuilding();
    const intercom = await createReportThread(f.building.id, "Intercom");
    await prisma.report.update({ where: { id: f.mine.id }, data: { threadId: intercom.id } });
    await signInAsAdmin(f.tenantRep);

    for (const [id, body] of [[f.mine.id, { threadId: intercom.id }], [f.neighbours.id, { threadId: null }]] as const) {
      const { response, changes } = await changesMadeBy(() => thread(id, body));
      expect(response.status).toBe(200);
      expect(changes).toEqual([]);
    }
  });

  it("is open to a system admin who has entered the building", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin, f.building.id);

    expect((await thread(f.mine.id, { title: "Heat" })).status).toBe(200);
    expect((await recorded())[0]).toMatchObject({ kind: "report_threaded", actorRole: "system_admin" });
  });

  it.each([
    ["a unit, even on its own report", (f: Fixture) => signInAsUnit(f.unitA), 401],
    ["a visitor who is not signed in", async () => {}, 401],
    ["a management rep", (f: Fixture) => signInAsAdmin(f.mgmtRep), 403],
    ["a system admin who has entered no building", (f: Fixture) => signInAsAdmin(f.systemAdmin), 404],
    ["a system admin who has entered another building", (f: Fixture) => signInAsAdmin(f.systemAdmin, f.elsewhere.id), 404],
    ["the tenant rep of another building", (f: Fixture) => signInAsAdmin(f.elsewhereRep), 404],
  ])("is refused for %s, and changes nothing", async (_, signIn, status) => {
    const f = await oneBuilding();
    const intercom = await createReportThread(f.building.id, "Intercom");
    await signIn(f);

    for (const body of [{ title: "Heat" }, { threadId: intercom.id }]) {
      const { response, changes } = await changesMadeBy(() => thread(f.mine.id, body));
      expect(response.status).toBe(status);
      expect(changes).toEqual([]);
    }
  });

  it("does not put a report into a thread of another building", async () => {
    const f = await oneBuilding();
    const theirs = await createReportThread(f.elsewhere.id, "Elsewhere heat");
    await signInAsAdmin(f.tenantRep);

    const { response, changes } = await changesMadeBy(() => thread(f.mine.id, { threadId: theirs.id }));

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("Elsewhere heat");
    expect(changes).toEqual([]);
  });

  it.each([
    ["an empty name", { title: "   " }],
    ["a name of 201 characters", { title: "t".repeat(201) }],
    ["a name with a NUL character", { title: "Heat\u0000" }],
    ["a name that is not text", { title: 7 }],
    ["a thread id that is not text", { threadId: 7 }],
    ["both a name and a thread", { title: "Heat", threadId: null }],
    ["neither a name nor a thread", {}],
    ["a body that is not an object", ["Heat"]],
  ])("refuses %s, and changes nothing", async (_, body) => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    const { response, changes } = await changesMadeBy(() => thread(f.mine.id, body));

    expect(response.status).toBe(400);
    expect(changes).toEqual([]);
  });

  it("takes a name of 200 characters", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    expect((await thread(f.mine.id, { title: "t".repeat(200) })).status).toBe(200);
  });
});

describe("when the entry in the admin log cannot be written", () => {
  beforeEach(refuseAuditEntries);
  afterEach(acceptAuditEntries);

  it.each<[string, (f: Fixture) => Promise<Response>]>([
    ["marking a report", (f) => mark(f.mine.id, { status: "replied" })],
    ["starting a thread", (f) => thread(f.mine.id, { title: "Heat" })],
    ["taking a report out of its thread", (f) => thread(f.neighbours.id, { threadId: null })],
  ])("the tenant rep's %s is undone", async (_, request) => {
    const f = await oneBuilding();
    const intercom = await createReportThread(f.building.id, "Intercom");
    await prisma.report.update({ where: { id: f.neighbours.id }, data: { threadId: intercom.id } });
    await signInAsAdmin(f.tenantRep);
    const before = await everyRow();

    await expect(request(f)).rejects.toThrow();

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("a unit still marks its own report: nothing of that goes to the log", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    expect((await mark(f.mine.id, { status: "replied" })).status).toBe(200);
  });
});

describe("a sent report is kept as it was sent", () => {
  it.each([
    ["the message", { message: "Nothing was wrong." }],
    ["the subject", { subject: "Never mind" }],
    ["the recipient", { recipient: "nobody@example.test" }],
    ["the time", { createdAt: new Date("2020-01-01") }],
  ])("the database refuses a change to %s", async (_, data) => {
    const f = await oneBuilding();

    await expect(prisma.report.update({ where: { id: f.mine.id }, data })).rejects.toThrow(/kept as it was sent/);

    expect(await prisma.report.findUniqueOrThrow({ where: { id: f.mine.id } })).toEqual(f.mine);
  });

  it("the database refuses a change to a mark that was made", async () => {
    const f = await oneBuilding();
    const change = await prisma.reportStatusChange.create({ data: { reportId: f.mine.id, from: "sent", to: "replied", markedBy: "unit" } });

    await expect(prisma.reportStatusChange.update({ where: { id: change.id }, data: { to: "resolved" } })).rejects.toThrow(/only ever added to/);
  });

  it("the status and the thread still change, and a report stays when its sender's row goes", async () => {
    const f = await oneBuilding();
    const intercom = await createReportThread(f.building.id, "Intercom");

    await prisma.report.update({ where: { id: f.reps.id }, data: { status: "replied", threadId: intercom.id } });
    await prisma.admin.delete({ where: { id: f.tenantRep.id } });

    expect(await prisma.report.findUniqueOrThrow({ where: { id: f.reps.id } })).toMatchObject({ adminId: null, senderRole: "tenant_rep", subject: REPS, status: "replied" });
  });

  const sourceFiles = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((item) => {
      const path = join(folder, item.name);
      if (item.isDirectory()) return item.name === "generated" ? [] : sourceFiles(path);
      return /\.(ts|tsx|mts|mjs|js)$/.test(item.name) ? [path] : [];
    });
  const code = [...sourceFiles("src"), ...sourceFiles("scripts"), "prisma/seed.ts"].map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const calls = (pattern: RegExp) => code.flatMap(({ path, text }) => [...text.matchAll(pattern)].map((match) => `${path}: ${match[1]}.${match[2]}`));

  it("no code deletes a report, or changes or deletes any of its history", () => {
    expect(calls(/\b(report)\s*\.\s*(delete\w*|upsert)\b/g)).toEqual([]);
    expect(calls(/\b(reportStatusChange|emailEvent|reportLink)\s*\.\s*(update\w*|upsert|delete\w*)\b/g)).toEqual([]);
  });

  it("no code reaches the tables with SQL of its own", () => {
    // The tables' names in the database. Code that names one is going around the Prisma models.
    const sql = /\b(report_status_changes|report_threads|report_links|email_events)\b|\b(FROM|INTO|UPDATE|TABLE)\s+"?reports\b/;

    expect(code.filter(({ text }) => sql.test(text)).map(({ path }) => path)).toEqual([]);
  });
});
