import { describe, expect, it } from "vitest";
import PostPrintPage from "@/app/post/[id]/print/page";
import ReportPrintPage from "@/app/reports/[id]/print/page";
import { readPostHistory } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { CALLERS, HOME_TITLE, MARK, expectNothingOfOther, twoBuildings } from "./helpers/cross-building";
import { NOT_FOUND } from "./helpers/page";
import { createReport } from "./helpers/reports";

// The print views, asked about from another building (tests/helpers/cross-building.ts).
// What each role gets inside its own building is in print.test.ts.

const HOME_SUBJECT = "Home heat report";

/** The two buildings, each with a sent report. */
async function twoBuildingsWithReports() {
  const f = await twoBuildings();
  const homeReport = await createReport(f.home.building.id, { unitId: f.home.unit.id, subject: HOME_SUBJECT });
  const report = await createReport(f.other.building.id, {
    unitId: f.other.unit.id,
    recipient: "otherside-landlord@example.test",
    subject: `${MARK} intercom`,
    message: `${MARK} message`,
  });
  f.other.ids.push(report.id);
  return { ...f, home: { ...f.home, report: homeReport }, other: { ...f.other, report } };
}

const withId = (id: string) => ({ params: Promise.resolve({ id }) });

describe.each(CALLERS)("the rows of another building, for $who", ({ caller }) => {
  it("have no print view: not its post for the whole building, its post for the tenant rep only or its sent report", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();

    await expect(PostPrintPage(withId(f.other.publicPost.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(PostPrintPage(withId(f.other.privatePost.id))).rejects.toMatchObject(NOT_FOUND);
    await expect(ReportPrintPage(withId(f.other.report.id))).rejects.toMatchObject(NOT_FOUND);
  });

  it("have no history to read: the other building's log says nothing about its posts", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();

    // The fixture's log holds a pin of this very post.
    expect(await readPostHistory((await getSession())!, f.other.publicPost.id)).toBeNull();
  });

  it("are neither read nor shown by the print of a post of the caller's own building", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();
    const page = () => PostPrintPage(withId(f.home.post.id));

    // A management rep has no print view, in its own building or any other.
    if (caller === "mgmtRep") return expect(page()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, page)).toContain(HOME_TITLE);
  });

  it("are neither read nor shown by the print of a report of the caller's own building", async () => {
    const f = await twoBuildingsWithReports();
    await f.signInAs[caller]();
    const page = () => ReportPrintPage(withId(f.home.report.id));

    if (caller === "mgmtRep") return expect(page()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, page)).toContain(HOME_SUBJECT);
  });
});
