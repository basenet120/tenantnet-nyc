import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as threadRoute } from "@/app/api/admin/reports/[id]/thread/route";
import { PATCH as markRoute } from "@/app/api/reports/[id]/route";
import ReportPage from "@/app/reports/[id]/page";
import ReportsPage from "@/app/reports/page";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { listReports, listReportThreads, readReport } from "@/lib/reports";
import { forgetAfterResponse } from "./helpers/after-response";
import { BY_ADMINS, BY_ANYONE, CALLERS, MARK, expectNothingOfOther, expectOutOfReach, fromOther, twoBuildings, type Attempt } from "./helpers/cross-building";
import { NOT_FOUND } from "./helpers/page";
import { createReport, createReportThread } from "./helpers/reports";
import { apiRequest } from "./helpers/request";

// Sent reports, asked about from another building (tests/helpers/cross-building.ts): every
// route and page of this phase that takes an id or reads inside a building. What each role
// sees inside its own building is in reports.test.ts.

// after() only works inside a real request. Here it keeps the work a route hands it, and
// expectOutOfReach() does the work before it looks at what the request changed.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

beforeEach(forgetAfterResponse);

const HOME_SUBJECT = "Home heat report";

/** The two buildings, each with a sent report in a thread; the other's has been marked. */
async function twoBuildingsWithReports() {
  const f = await twoBuildings();
  const homeThread = await createReportThread(f.home.building.id, "Home heat thread");
  const homeReport = await createReport(f.home.building.id, { unitId: f.home.unit.id, subject: HOME_SUBJECT, threadId: homeThread.id });

  const thread = await createReportThread(f.other.building.id, `${MARK} intercom thread`);
  const report = await createReport(f.other.building.id, {
    unitId: f.other.unit.id,
    recipient: "otherside-landlord@example.test",
    subject: `${MARK} intercom`,
    message: `${MARK} message`,
    threadId: thread.id,
    status: "replied",
  });
  const change = await prisma.reportStatusChange.create({ data: { reportId: report.id, from: "sent", to: "replied", markedBy: "unit" } });
  // What the tracking keeps of it: a wrapped link and the fact that it was followed.
  const link = await prisma.reportLink.create({ data: { reportId: report.id, tokenHash: "otherside-token-hash", url: "https://otherside.example.test/photos" } });
  const event = await prisma.emailEvent.create({ data: { reportId: report.id, kind: "click", linkId: link.id, agentClass: "browser", region: "US-NY" } });
  f.other.ids.push(thread.id, report.id, change.id, link.id, event.id);

  return { ...f, home: { ...f.home, report: homeReport, thread: homeThread }, other: { ...f.other, report, thread } };
}

type Fixture = Awaited<ReturnType<typeof twoBuildingsWithReports>>;

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const mark = (id: string, status: string) => markRoute(apiRequest("/api/reports/x", { method: "PATCH", body: { status } }), withId(id));
const thread = (id: string, body: unknown) => threadRoute(apiRequest("/api/admin/reports/x/thread", { method: "PATCH", body }), withId(id));

// expectOutOfReach() hands a request the fixture of the helper; these read this file's own.
const attempt = (name: string, request: (f: Fixture) => Promise<Response>, status: Attempt["status"]): Attempt => ({
  attempt: name,
  request: (f) => request(f as Fixture),
  status,
});

const ATTEMPTS: Attempt[] = [
  attempt("PATCH /api/reports/[id] on its report", (f) => mark(f.other.report.id, "resolved"), BY_ANYONE),
  attempt("PATCH /api/reports/[id] taking back the mark on its report", (f) => mark(f.other.report.id, "sent"), BY_ANYONE),
  attempt("PATCH /api/admin/reports/[id]/thread starting a thread with its report", (f) => thread(f.other.report.id, { title: "Mine now" }), BY_ADMINS),
  attempt("PATCH /api/admin/reports/[id]/thread taking its report out of its thread", (f) => thread(f.other.report.id, { threadId: null }), BY_ADMINS),
  attempt("PATCH /api/admin/reports/[id]/thread moving its report into a thread of the caller's building", (f) => thread(f.other.report.id, { threadId: f.home.thread.id }), BY_ADMINS),
  attempt("PATCH /api/admin/reports/[id]/thread putting a report of the caller's building into its thread", (f) => thread(f.home.report.id, { threadId: f.other.thread.id }), BY_ADMINS),
];

describe.each(CALLERS)("the sent reports of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("are out of reach of $attempt", async (attempt) => {
    const f = await twoBuildingsWithReports();
    await expectOutOfReach(f, caller, attempt);
  });

  it("are neither read nor shown by the list of sent reports", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();

    // A management rep has no such page, in its own building or any other.
    if (caller === "mgmtRep") return expect(ReportsPage()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, () => ReportsPage())).toContain(HOME_SUBJECT);
  });

  it("have no page", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();

    await expect(ReportPage(withId(f.other.report.id))).rejects.toMatchObject(NOT_FOUND);
  });

  it("are not given by the functions every page reads reports through", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();
    const session = (await getSession())!;

    expect(await readReport(session, f.other.report.id)).toBeNull();
    expect(fromOther(JSON.stringify([await listReports(session), await listReportThreads(session)]), f)).toEqual([]);
  });
});
