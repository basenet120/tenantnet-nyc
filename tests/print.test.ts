import { describe, expect, it, vi } from "vitest";
import PostPrintPage from "@/app/post/[id]/print/page";
import ReportPrintPage from "@/app/reports/[id]/print/page";
import { readPostHistory } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { NOT_FOUND, elementsNamed, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { createReport, createReportThread } from "./helpers/reports";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// The print views of a post and of a sent report: who gets one, and what is on it. A print
// is taken to a court or a city agency, so it carries the whole record and nothing that the
// page it is printed from would keep back: no person's name, no address of an account, and
// nothing at all for a management rep. Another building's rows are in
// print-cross-building.test.ts.

const BLOB_TOKEN = "vercel_blob_rw_teststore_secret";
const OWN_PHOTO = "https://teststore.public.blob.vercel-storage.com/uploads/radiator-abc123.jpg";
const OWN_COMMENT_PHOTO = "https://teststore.public.blob.vercel-storage.com/uploads/thermometer-def456.jpg";
const FOREIGN_PHOTO = "https://tracker.example.test/pixel.jpg";

const TITLE = "Sin calefacción desde el lunes";
const TITLE_EN = "No heat since Monday";
const BODY = "Hace 11 grados en el dormitorio.";
const BODY_EN = "It is 52 degrees in the bedroom.";
const PRIVATE_TITLE = "Rent strike plans";
const SUBJECT = "No heat in 3B since Monday";
const MESSAGE = "The radiators have been cold for four days.";
const THREAD = "Heat, winter 2026";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 15, minute));

/**
 * One building. Unit 3B wrote a public post in Spanish (with photos, comments by a
 * neighbour and by both reps, and a status that was changed twice) and a private post, and
 * sent a report that was tracked, marked and put in a thread. A second building beside it.
 */
async function oneBuilding() {
  const building = await createBuilding({ name: "Home House", address: "12 Example Street", zip: "10027" });
  const section = await createSection(building.id, { name: "Repairs", slug: "repairs", hasIssueTracking: true });
  const unitA = await createUnit(building.id, {
    label: "3B",
    firstName: "Adalheid",
    lastName: "Zimmerwald",
    email: "adalheid@example.test",
    phone: "212-555-0142",
    username: "adalheid3b",
    passwordHash: "hash-of-3b",
    qrToken: "door-code-of-3b",
  });
  const unitB = await createUnit(building.id, { label: "4C", firstName: "Bertil" });
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: "rep@example.test", name: "Robin Rep" });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: "manager@example.test", name: "Morgan Manager" });
  const systemAdmin = await createAdmin("system_admin", null, { email: "sysop@example.test", name: "Sasha Sysop" });

  const post = await createPost(section, {
    unitId: unitA.id,
    title: TITLE,
    titleEn: TITLE_EN,
    body: BODY,
    bodyEn: BODY_EN,
    language: "es",
    status: "fixed",
    createdAt: at(0),
  });
  await prisma.image.create({ data: { postId: post.id, url: OWN_PHOTO, createdAt: at(0) } });
  await prisma.image.create({ data: { postId: post.id, url: FOREIGN_PHOTO, createdAt: at(1) } });
  const neighbourComment = await createComment(post.id, { unitId: unitB.id, body: "Same in 4C", createdAt: at(5) });
  await prisma.image.create({ data: { commentId: neighbourComment.id, url: OWN_COMMENT_PHOTO } });
  await createComment(post.id, { adminId: tenantRep.id, body: "I called the super", createdAt: at(6) });
  await createComment(post.id, { adminId: mgmtRep.id, body: "A plumber is booked", createdAt: at(7) });

  const privatePost = await createPost(section, { unitId: unitA.id, title: PRIVATE_TITLE, body: "Who is in?", visibility: "private" });
  const otherPost = await createPost(section, { unitId: unitB.id, title: "Mailbox lock" });

  // The admin log, as the routes write it: about the post, about other posts, about no post.
  const byRep = { buildingId: building.id, actorRole: "tenant_rep", actorId: tenantRep.id };
  const author = { unit: "3B" };
  await prisma.auditLogEntry.createMany({
    data: [
      { ...byRep, kind: "post_status_changed", postId: post.id, unitId: unitA.id, createdAt: at(10), details: { author, from: { code: "reported" }, to: { code: "acknowledged" } } },
      { ...byRep, kind: "post_pinned", postId: post.id, unitId: unitA.id, createdAt: at(11), details: { author } },
      { ...byRep, actorRole: "system_admin", actorId: systemAdmin.id, kind: "post_status_changed", postId: post.id, unitId: unitA.id, createdAt: at(12), details: { author, from: { code: "acknowledged" }, to: { code: "fixed" } } },
      { ...byRep, kind: "post_status_changed", postId: otherPost.id, unitId: unitB.id, createdAt: at(13), details: { author: { unit: "4C" }, from: { code: "none" }, to: { code: "unresolved" } } },
      { ...byRep, kind: "post_unpinned", postId: privatePost.id, unitId: unitA.id, restricted: true, createdAt: at(14), details: { author } },
      { ...byRep, kind: "section_renamed", createdAt: at(15), details: { from: "Fixes", to: "Repairs" } },
    ],
  });

  const thread = await createReportThread(building.id, THREAD);
  const report = await createReport(building.id, {
    unitId: unitA.id,
    subject: SUBJECT,
    message: MESSAGE,
    recipient: "landlord@example.test",
    copyToSender: true,
    status: "replied",
    threadId: thread.id,
    openTokenHash: "hash-of-the-open-token",
    createdAt: at(20),
  });
  await prisma.reportStatusChange.create({ data: { reportId: report.id, from: "opened", to: "replied", markedBy: "unit", createdAt: at(40) } });
  const link = await prisma.reportLink.create({ data: { reportId: report.id, tokenHash: "hash-of-the-link-token", url: "https://photos.example.test/radiator" } });
  await prisma.emailEvent.create({ data: { reportId: report.id, kind: "open", agentClass: "mail_proxy", region: "US-NY", createdAt: at(30) } });
  await prisma.emailEvent.create({ data: { reportId: report.id, kind: "click", linkId: link.id, agentClass: "browser", region: "US-NJ", createdAt: at(31) } });
  const neighboursReport = await createReport(building.id, { unitId: unitB.id, subject: "Leak in 4C" });

  const elsewhere = await createBuilding({ name: "Elsewhere" });
  const elsewhereUnit = await createUnit(elsewhere.id, { label: "3B" });
  const elsewhereRep = await createAdmin("tenant_rep", elsewhere.id);

  return { building, section, unitA, unitB, tenantRep, mgmtRep, systemAdmin, post, privatePost, otherPost, report, neighboursReport, elsewhere, elsewhereUnit, elsewhereRep };
}

type Fixture = Awaited<ReturnType<typeof oneBuilding>>;

/**
 * Everyone who might ask for a print, and what they get: of unit 3B's public post, of its
 * private post, and of the report it sent. A print view is for the tenant side of the
 * building. A management rep gets none, not even of a post it can read on the site.
 */
const VIEWERS: { who: string; signIn: (f: Fixture) => Promise<unknown>; publicPost: boolean; privatePost: boolean; report: boolean }[] = [
  { who: "the unit that wrote it", signIn: (f) => signInAsUnit(f.unitA), publicPost: true, privatePost: true, report: true },
  { who: "another unit of the building", signIn: (f) => signInAsUnit(f.unitB), publicPost: true, privatePost: false, report: false },
  { who: "the tenant rep", signIn: (f) => signInAsAdmin(f.tenantRep), publicPost: true, privatePost: true, report: true },
  { who: "a management rep", signIn: (f) => signInAsAdmin(f.mgmtRep), publicPost: false, privatePost: false, report: false },
  { who: "a system admin who has entered the building", signIn: (f) => signInAsAdmin(f.systemAdmin, f.building.id), publicPost: true, privatePost: true, report: true },
  { who: "a system admin who has entered no building", signIn: (f) => signInAsAdmin(f.systemAdmin), publicPost: false, privatePost: false, report: false },
  { who: "a system admin who has entered another building", signIn: (f) => signInAsAdmin(f.systemAdmin, f.elsewhere.id), publicPost: false, privatePost: false, report: false },
  { who: "a unit of another building", signIn: (f) => signInAsUnit(f.elsewhereUnit), publicPost: false, privatePost: false, report: false },
  { who: "the tenant rep of another building", signIn: (f) => signInAsAdmin(f.elsewhereRep), publicPost: false, privatePost: false, report: false },
];

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const postPrint = (id: string) => PostPrintPage(withId(id));
const reportPrint = (id: string) => ReportPrintPage(withId(id));
/** What a print page hands the sheet it is printed on: the building, the address, who printed it and when. */
const frame = (page: unknown) => elementsNamed(page, "PrintRecord")[0];

/** Whether `parts` all appear in `text`, each after the one before it. */
function inOrder(text: string, ...parts: string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const found = text.indexOf(part, from);
    if (found < 0) return false;
    from = found + part.length;
  }
  return true;
}

/** What a person's account would add to a page: none of it belongs on a print. */
const PERSONAL = ["Adalheid", "Zimmerwald", "adalheid@example.test", "212-555-0142", "adalheid3b", "hash-of-3b", "door-code-of-3b", "Bertil", "Robin Rep", "rep@example.test", "Morgan Manager", "manager@example.test", "Sasha Sysop", "sysop@example.test"];

describe.each(VIEWERS)("the print views, for $who", ({ signIn, publicPost, privatePost, report }) => {
  it(publicPost ? "has the print of a public post" : "has no print of a public post", async () => {
    const f = await oneBuilding();
    await signIn(f);

    if (!publicPost) return expect(postPrint(f.post.id)).rejects.toMatchObject(NOT_FOUND);
    const text = pageText(await postPrint(f.post.id));
    expect(text).toContain(TITLE);
    expect(text).toContain(BODY);
  });

  it(privatePost ? "has the print of the unit's private post" : "has no print of the unit's private post", async () => {
    const f = await oneBuilding();
    await signIn(f);

    if (!privatePost) return expect(postPrint(f.privatePost.id)).rejects.toMatchObject(NOT_FOUND);
    expect(pageText(await postPrint(f.privatePost.id))).toContain(PRIVATE_TITLE);
  });

  it(report ? "has the print of the unit's sent report" : "has no print of the unit's sent report", async () => {
    const f = await oneBuilding();
    await signIn(f);

    if (!report) return expect(reportPrint(f.report.id)).rejects.toMatchObject(NOT_FOUND);
    const text = pageText(await reportPrint(f.report.id));
    expect(text).toContain(SUBJECT);
    expect(text).toContain(MESSAGE);
  });

  it(publicPost ? "is given the post's recorded history" : "is given no history of the post", async () => {
    const f = await oneBuilding();
    await signIn(f);

    const history = await readPostHistory((await getSession())!, f.post.id);

    if (!publicPost) return expect(history).toBeNull();
    expect(history!.map((line) => line.kind)).toEqual(["post_status_changed", "post_pinned", "post_status_changed"]);
  });

  it("is shown no person's name, address, phone number, password or door code", async () => {
    const f = await oneBuilding();
    await signIn(f);

    for (const page of [() => postPrint(f.post.id), () => postPrint(f.privatePost.id), () => reportPrint(f.report.id)]) {
      const text = await page().then(pageText, () => "");
      for (const detail of PERSONAL) expect(text).not.toContain(detail);
    }
  });
});

describe("a print view", () => {
  it("sends a visitor who is not signed in to the front page", async () => {
    const f = await oneBuilding();

    await expect(postPrint(f.post.id)).rejects.toMatchObject(redirectTo("/"));
    await expect(reportPrint(f.report.id)).rejects.toMatchObject(redirectTo("/"));
  });

  it("answers an id that does not exist as it answers one the viewer may not see", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    await expect(postPrint("no-such-post")).rejects.toMatchObject(NOT_FOUND);
    await expect(reportPrint("no-such-report")).rejects.toMatchObject(NOT_FOUND);
  });

  it("reads nothing of a post for a management rep, who can read that post on the site", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.mgmtRep);

    const rows = await rowsReadBy(() => postPrint(f.post.id).catch(() => null));

    expect(rows).not.toContain(TITLE);
    expect(rows).not.toContain(BODY);
    expect(rows).not.toContain("Same in 4C");
  });

  it("reads no account row beyond the caller's own: a unit is its label, an admin its role", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitB);

    const rows = await rowsReadBy(() => postPrint(f.post.id));

    for (const detail of ["Adalheid", "Zimmerwald", "adalheid@example.test", "212-555-0142", "hash-of-3b", "door-code-of-3b", "Robin Rep", "rep@example.test", "Morgan Manager", "manager@example.test"]) {
      expect(rows).not.toContain(detail);
    }
  });
});

describe("the print of a post", () => {
  it("carries the building, the section, the author's unit, the times with their zone, and the status", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test");
    const f = await oneBuilding();
    await signInAsUnit(f.unitB);

    const page = await postPrint(f.post.id);
    const text = pageText(page);

    expect(text).toContain("Home House");
    expect(text).toContain("12 Example Street");
    expect(text).toContain("10027");
    expect(text).toContain("Repairs");
    expect(text).toContain("Unit 3B");
    // 15:00 UTC on 3 November 2026 is 10:00 in New York, and the print says which zone.
    expect(text).toContain("Nov 3, 2026, 10:00 AM EST");
    // The status in its own field: the history below names it too.
    expect(elementsNamed(page, "dd").map((field) => field.children)).toContain("Fixed");
    expect(text).toContain(`https://tenants.example.test/post/${f.post.id}`);
  });

  it("carries the text as written, and the stored English version beside it", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const text = pageText(await postPrint(f.post.id));

    expect(text.indexOf(TITLE)).toBeGreaterThan(-1);
    expect(text.indexOf(TITLE_EN)).toBeGreaterThan(text.indexOf(BODY));
    expect(text).toContain(BODY_EN);
    expect(text).toContain("Spanish");
  });

  it("has no English version of a post written in English", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const text = pageText(await postPrint(f.privatePost.id));

    expect(text).not.toContain("English version");
  });

  it("carries the comments, each under a unit's label or an admin's role", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const text = pageText(await postPrint(f.post.id));

    expect(inOrder(text, "Unit 4C", "Same in 4C", "Tenant rep", "I called the super", "Management rep", "A plumber is booked")).toBe(true);
    expect(text).toContain("Nov 3, 2026, 10:05 AM EST");
  });

  it("carries what the admins did to the post, oldest first, and says the history may be incomplete", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitB);

    const text = pageText(await postPrint(f.post.id));

    expect(inOrder(text, "Nov 3, 2026, 10:10 AM EST", "Tenant rep", "from Reported to Acknowledged", "Pinned a post", "Nov 3, 2026, 10:12 AM EST", "System admin", "from Acknowledged to Fixed")).toBe(true);
    expect(text).toContain("may be incomplete");
    // Nothing of another post's history, or of what was done elsewhere in the building.
    expect(text).not.toContain("Unresolved");
    expect(text).not.toContain("Unpinned");
    expect(text).not.toContain("Fixes");
  });

  it("shows the photos uploaded to this site, and none kept anywhere else", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", BLOB_TOKEN);
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const page = await postPrint(f.post.id);

    expect(elementsNamed(page, "img").map((image) => image.src)).toEqual([OWN_PHOTO, OWN_COMMENT_PHOTO]);
    expect(pageText(page)).not.toContain("tracker.example.test");
  });

  it("shows no photo when it cannot tell which are its own, and says that photos are missing", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const page = await postPrint(f.post.id);

    expect(elementsNamed(page, "img")).toEqual([]);
    expect(pageText(page)).toContain("not shown");
  });

  it("does not say who else may see the post", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    for (const id of [f.post.id, f.privatePost.id]) {
      expect(pageText(await postPrint(id))).not.toMatch(/\b(private|public|visibility|visible)\b/i);
    }
  });

  it("says when it was printed and by which kind of account, not by which unit", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);
    const today = new Intl.DateTimeFormat("en", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }).format(new Date());

    // Unit 4C's post, printed by 3B: the paper may be handed on, and does not say who made it.
    const page = await postPrint(f.otherPost.id);

    expect(frame(page).printedBy).toBe("A tenant account of this building");
    expect(frame(page).printed).toMatch(new RegExp(`^${today}, .* E[SD]T$`));
    expect(pageText(page)).toContain("Unit 4C");
    expect(pageText(page)).not.toContain("3B");
  });

  it("names the role of an admin who prints it", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    expect(frame(await postPrint(f.post.id)).printedBy).toBe("Tenant rep");
  });
});

describe("readPostHistory", () => {
  it("gives a private post's history to those who may open the post, and to nobody else", async () => {
    const f = await oneBuilding();
    const kindsFor = async () => (await readPostHistory((await getSession())!, f.privatePost.id))?.map((line) => line.kind) ?? null;

    await signInAsUnit(f.unitA);
    expect(await kindsFor()).toEqual(["post_unpinned"]);
    await signInAsAdmin(f.tenantRep);
    expect(await kindsFor()).toEqual(["post_unpinned"]);
    await signInAsUnit(f.unitB);
    expect(await kindsFor()).toBeNull();
    await signInAsAdmin(f.mgmtRep);
    expect(await kindsFor()).toBeNull();
  });

  it("gives the details of each line, and which admin account acted to nobody", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitB);

    const history = await readPostHistory((await getSession())!, f.post.id);

    expect(history![0]).toMatchObject({ at: at(10), actorRole: "tenant_rep", details: { author: { unit: "3B" }, from: { code: "reported" }, to: { code: "acknowledged" } } });
    expect(JSON.stringify(history)).not.toContain(f.tenantRep.id);
    expect(JSON.stringify(history)).not.toContain(f.systemAdmin.id);
  });

  it("leaves out a kind of entry it does not know, until that kind is added to it", async () => {
    const f = await oneBuilding();
    await prisma.auditLogEntry.create({
      data: { buildingId: f.building.id, actorRole: "tenant_rep", actorId: f.tenantRep.id, kind: "post_visibility_changed", postId: f.post.id, details: { to: { code: "private" } } },
    });
    await signInAsUnit(f.unitA);

    const history = await readPostHistory((await getSession())!, f.post.id);

    expect(history!.map((line) => line.kind)).not.toContain("post_visibility_changed");
  });

  it("gives nothing for a missing id", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    expect(await readPostHistory((await getSession())!, undefined as unknown as string)).toBeNull();
    expect(await readPostHistory((await getSession())!, "")).toBeNull();
  });
});

describe("the print of a sent report", () => {
  it("carries the building, the sender's unit, the recipient, the time with its zone, and the status", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test");
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const text = pageText(await reportPrint(f.report.id));

    expect(text).toContain("Home House");
    expect(text).toContain("12 Example Street");
    expect(text).toContain("Unit 3B");
    expect(text).toContain("landlord@example.test");
    expect(text).toContain("Nov 3, 2026, 10:20 AM EST");
    expect(text).toContain("Replied");
    expect(text).toContain("the sender");
    expect(text).toContain(`https://tenants.example.test/reports/${f.report.id}`);
  });

  it("carries the timeline, oldest first: sent, opened, a link followed, marked", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    const text = pageText(await reportPrint(f.report.id));

    expect(inOrder(text, "10:20 AM EST", "Report sent", "10:30 AM EST", "US-NY", "10:31 AM EST", "https://photos.example.test/radiator", "US-NJ", "10:40 AM EST", "Marked as", "Replied")).toBe(true);
  });

  it("prints the tracking with the note on what an open does and does not show", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitA);

    const text = pageText(await reportPrint(f.report.id));

    expect(text).toContain("Times opened");
    expect(text).toContain("What it does not show: who did it.");
  });

  it("prints no tracking for a report that was not tracked", async () => {
    const f = await oneBuilding();
    await signInAsUnit(f.unitB);

    const text = pageText(await reportPrint(f.neighboursReport.id));

    expect(text).toContain("Leak in 4C");
    expect(text).not.toContain("Times opened");
  });

  it("leaves out the thread the tenant rep filed it under, and every token", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.tenantRep);

    const text = pageText(await reportPrint(f.report.id));

    expect(text).not.toContain(THREAD);
    expect(text).not.toContain("hash-of-the-open-token");
    expect(text).not.toContain("hash-of-the-link-token");
  });

  it("says when it was printed and by which kind of account", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin, f.building.id);

    const page = await reportPrint(f.report.id);

    expect(frame(page).printedBy).toBe("System Admin");
    expect(frame(page).printed).toMatch(/ E[SD]T$/);
  });
});
