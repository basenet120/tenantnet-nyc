import { expect } from "vitest";
import { createUnitSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { runAfterResponse } from "./after-response";
import { everyRow, rowsChanged } from "./database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./factories";
import { pageText, rowsReadBy } from "./page";
import { signInAsAdmin, signInAsUnit } from "./session";

// Two buildings, for the tests that ask one building's accounts about the other's rows.
// Everyone who signs in belongs to the first, "home". Every route and page that takes an id
// or acts inside a building is asked about the second, and must neither show nor change a
// single row of it. tests/cross-building.test.ts does that for what exists today; a phase
// does it for its own routes and pages in its own file, tests/<phase>-cross-building.test.ts:
//
//   const ATTEMPTS: Attempt[] = [
//     { attempt: "DELETE /api/documents/[id] on its document", request: (f) => …, status: BY_ADMINS },
//   ];
//
//   describe.each(CALLERS)("the rows of another building, for $who", ({ caller }) => {
//     it.each(ATTEMPTS)("are out of reach of $attempt", async (attempt) => {
//       const f = await twoBuildings();
//       await expectOutOfReach(f, caller, attempt);
//     });
//
//     it("are neither read nor shown by the documents page", async () => {
//       const f = await twoBuildings();
//       await f.signInAs[caller]();
//       await expectNothingOfOther(f, () => DocumentsPage());
//     });
//   });
//
// A phase that adds a table gives the other building a row of its own on top of the fixture,
// with MARK in every text of it, and adds the row's id to `f.other.ids`: the mark and the ids
// are how a leak is recognized.
//
// Mocks are per test file (vi.mock cannot be shared), so a file adds the ones it needs:
//
// - A route that hands work to after() or afterResponse(): the queue in ./after-response,
//   so that changesMadeBy() can do that work before it looks at what changed. Its header
//   has the vi.mock("next/server", …) to copy. Add beforeEach(forgetAfterResponse).
// - A file that sets RESEND_API_KEY: the Resend client, as the header of ./outbox shows.
//   Without a key nothing is sent and no mock is needed.
// - A route that calls fetch: vi.spyOn(globalThis, "fetch"), rejecting in beforeEach, so
//   that nothing reaches the network.

/** Every text that belongs to the other building carries this word, in some letter case. */
export const MARK = "Otherside";

export const HOME_TITLE = "Home hallway light";

export async function twoBuildings() {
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
  const privatePost = await createPost(ownSection, { ...byUnit, title: `${MARK} rent strike`, body: `${MARK} private body`, visibility: "admin_only" });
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

export type Fixture = Awaited<ReturnType<typeof twoBuildings>>;
export type Caller = keyof Fixture["signInAs"];

export const CALLERS = [
  { caller: "unit", who: "a unit" },
  { caller: "tenantRep", who: "the tenant rep" },
  { caller: "mgmtRep", who: "a management rep" },
  { caller: "systemAdmin", who: "a system admin who has entered a building" },
] as const;

// The accounts of one building. The system routes and pages are closed to all of them.
export const BUILDING_ACCOUNTS = CALLERS.filter(({ caller }) => caller !== "systemAdmin");

/** What `text` holds of the other building: the marker, or the id of one of its rows. */
export function fromOther(text: string, { other }: Fixture): string[] {
  const found = other.ids.filter((id) => text.includes(id));
  if (text.toLowerCase().includes(MARK.toLowerCase())) found.push(MARK);
  return found;
}

/** Does the request, then the work it left for after the response, and says which rows changed. */
export async function changesMadeBy(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  await runAfterResponse();
  return { response, changes: rowsChanged(before, await everyRow()) };
}

// Who is refused how. A unit has no admin session; a management rep may change nothing;
// the others are told the row does not exist.
export const BY_ADMINS = { unit: 401, tenantRep: 404, mgmtRep: 403, systemAdmin: 404 };
export const BY_POSTERS = { unit: 404, tenantRep: 404, mgmtRep: 403, systemAdmin: 404 };
export const BY_ANYONE = { unit: 404, tenantRep: 404, mgmtRep: 404, systemAdmin: 404 };

/** One request that names a row of the other building, and the status each caller is to get. */
export type Attempt = { attempt: string; request: (f: Fixture) => Promise<Response>; status: Record<Caller, number> };

/**
 * Makes the attempt as `caller`. It must be answered with the status the attempt names, with
 * nothing of the other building in the answer, and without a row changed in any table.
 */
export async function expectOutOfReach(f: Fixture, caller: Caller, { request, status }: Attempt) {
  await f.signInAs[caller]();

  const { response, changes } = await changesMadeBy(() => request(f));

  expect(response.status).toBe(status[caller]);
  expect(fromOther(await response.text(), f)).toEqual([]);
  expect(changes).toEqual([]);
}

/**
 * Calls `page` as whoever is signed in. Nothing of the other building may be among the rows
 * it reads, shown or not, or in what it is about to show. Returns the text of the page, to
 * check that the caller's own building is there: an empty page would pass as well.
 */
export async function expectNothingOfOther(f: Fixture, page: () => Promise<unknown>): Promise<string> {
  expect(fromOther(await rowsReadBy(page), f)).toEqual([]);
  const text = pageText(await page());
  expect(fromOther(text, f)).toEqual([]);
  return text;
}
