import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { passwordHashFor } from "./helpers/accounts";
import { forgetAfterResponse, runAfterResponse } from "./helpers/after-response";
import { adminAccounts, adminNavFor, inTheWordsOfBefore, withoutWhatB7Added } from "./helpers/b7-walk";
import { resetDatabase } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { createLocalResource, createSkillListing } from "./helpers/mutual-aid";
import { acceptEmail, sentEmails } from "./helpers/outbox";
import { createReport } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { VAULT_TOKEN, fakeVaultStore, type FakeVaultStore } from "./helpers/vault";

// Phase B7 replaced the three fixed admin roles with roles made of permissions. A system
// admin, a tenant rep and a management rep must see and be able to do exactly what they
// did before it: this walks one building, and the building next to it, as each kind of
// visitor, asks every page and every route, and writes down what each answered: the page
// as it is drawn, the status and body of a route, the rows a request changed, the emails
// it sent.
//
// The result was recorded on the code as it was before B7 (tests/b7-unchanged/), and this
// file has not been changed since, but for a placeholder in steady(), for the tags that the
// settings are told since phase B14. Run it against the code as it is now:
//
//   B7_WALK=check npx vitest run tests/b7-unchanged.test.ts
//
// It fails on the first visitor whose record differs, and writes what it got next to the
// kept record, as <visitor>.now.txt, to compare the two. B7_WALK=record replaces the kept
// records with what the code answers now: only after a page or a route was changed on
// purpose, and after reading the difference. It does not run with the other tests: every
// later change to a page would have to change the records, in one file that every phase
// would then edit.
//
// What cannot be asked in the same words on both sides of B7 is in ./helpers/b7-walk.ts,
// and so are the two links B7 added to the navigation, which the kept records cannot have.

const MODE = process.env.B7_WALK;
const RECORDS = join("tests", "b7-unchanged");

// ─── Stand-ins for what only works inside a real request or leaves the machine ───

const { send, sendBatch, blob, at } = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return {
    send: vi.fn(),
    sendBatch: vi.fn(),
    blob: { get: vi.fn(), head: vi.fn(), del: vi.fn(), clientToken: vi.fn(), BlobNotFoundError },
    at: { pathname: "/" },
  };
});

vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send: sendBatch };
  },
}));
vi.mock("@vercel/blob", () => ({ get: blob.get, head: blob.head, del: blob.del, put: vi.fn(), BlobNotFoundError: blob.BlobNotFoundError }));
vi.mock("@vercel/blob/client", () => ({ generateClientTokenFromReadWriteToken: blob.clientToken }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));
vi.mock("next/font/google", () => ({ DM_Sans: () => ({ variable: "" }), Archivo_Black: () => ({ variable: "" }) }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => at.pathname,
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => createElement("a", { href }, children),
}));

// ─── The scene ───────────────────────────────────────────

/** The moment the walk happens: a Tuesday at noon in New York. */
const NOW = new Date("2026-12-15T17:00:00.000Z");
const ago = (days: number, minutes = 0) => new Date(NOW.getTime() - days * 86_400_000 + minutes * 60_000);

const NAMES = [
  "home", "home.issues", "home.community", "home.organizing", "home.mutualAid",
  "unitA", "unitB", "unitC", "tenantRep", "mgmtRep", "systemInside", "systemOutside", "systemElsewhere",
  "post.open", "post.bulletin", "post.organizing", "post.mutualAid", "post.adminOnly", "post.repAdminOnly", "post.toUnits", "post.draft", "post.old", "post.spanish",
  "comment.unitB", "comment.rep", "comment.mgmt", "comment.system", "comment.onAdminOnly", "comment.onToUnits", "comment.onOrganizing",
  "report.unitA", "report.unitB", "report.rep", "report.system", "thread.heat", "link.unitA",
  "doc.unitA", "doc.unitB", "doc.reps", "doc.tenants", "doc.everyone", "doc.pendingRep", "doc.pendingUnitA",
  "skill.unitA", "skill.unitB", "resource.hardware", "signup.pending", "signup.approved", "record.home",
  "other", "other.issues", "other.organizing", "other.unit", "other.rep", "other.mgmt",
  "other.post.open", "other.post.adminOnly", "other.post.organizing", "other.comment", "other.report",
  "other.doc.everyone", "other.doc.reps", "other.skill", "other.resource", "record.other",
] as const;
type Name = (typeof NAMES)[number];

/** A fixed id for each row of the scene, so that a record says which row an answer names. */
const ID = Object.fromEntries(NAMES.map((name, index) => [name, `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`])) as Record<Name, string>;
const NAME_OF = new Map(Object.entries(ID).map(([name, id]) => [id, name]));

const PASSWORD = "the-password-of-the-walk";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let store: FakeVaultStore;
let passwordHash: string;

async function vaultDocument(name: Name, owner: { unitId: string; ownerSince: Date } | { audience: "reps" | "tenants" | "everyone" }, buildingId: string, days: number, stored = true) {
  const pathname = `vault/${buildingId}/${"unitId" in owner ? owner.unitId : "building"}/${ID[name]}.pdf`;
  await prisma.vaultDocument.create({
    data: { id: ID[name], buildingId, ...owner, title: `${name} lease.pdf`, contentType: "application/pdf", sizeBytes: 1000, pathname, createdAt: ago(days), storedAt: stored ? ago(days) : null },
  });
  store.set(pathname, { size: 1000, contentType: "application/pdf" });
}

/** One building with everything in it, and a second one, "Otherside", that nobody of the first may reach. */
async function buildScene() {
  await resetDatabase();
  store = fakeVaultStore(blob);

  const home = await createBuilding({ id: ID.home, name: "Home House", address: "1 Home Street", managementCompany: "Home Realty", managementEmail: "office@home-realty.example.test", replyEmail: "home-house@example.test", createdAt: ago(60) });
  const section = (name: Name, fields: Parameters<typeof createSection>[1]) => createSection(name.startsWith("other") ? ID.other : home.id, { id: ID[name], ...fields });
  const issues = await section("home.issues", { slug: "issues", name: "Home issues", description: "Repairs", hasIssueTracking: true, sortOrder: 1 });
  const community = await section("home.community", { slug: "community", name: "Home community", sortOrder: 2 });
  const organizing = await section("home.organizing", { slug: "organizing", name: "Home organizing", tenantOnly: true, sortOrder: 3 });
  const mutualAid = await section("home.mutualAid", { slug: "mutual-aid", name: "Home mutual aid", tenantOnly: true, mutualAid: true, sortOrder: 4 });

  const registered = { passwordHash, isRegistered: true, qrTokenCreatedAt: ago(50), createdAt: ago(50) };
  const unitA = await createUnit(home.id, { id: ID.unitA, floor: 1, letter: "A", label: "1A", qrToken: "home-door-code-1a", firstName: "Ana", lastName: "Alvarez", email: "unit-1a@example.test", username: "home_1a", phone: "212-555-0101", ...registered });
  const unitB = await createUnit(home.id, { id: ID.unitB, floor: 2, letter: "B", label: "2B", qrToken: "home-door-code-2b", firstName: "Ben", lastName: "Brown", email: "unit-2b@example.test", username: "home_2b", ...registered });
  const unitC = await createUnit(home.id, { id: ID.unitC, floor: 3, letter: "C", label: "3C", qrToken: "home-door-code-3c", isRegistered: false, qrTokenCreatedAt: ago(10), createdAt: ago(50) });

  const tenantRep = await createAdmin("tenant_rep", home.id, { id: ID.tenantRep, email: "rep@example.test", name: "Rita Rep", passwordHash, autoForwardPosts: true, notifyDigest: true, createdAt: ago(59) });
  const mgmtRep = await createAdmin("mgmt_rep", home.id, { id: ID.mgmtRep, email: "mgmt@example.test", name: "Max Manager", passwordHash, invitedBy: tenantRep.id, autoForwardPosts: true, notifyDigest: true, createdAt: ago(29) });
  const system = (name: Name, n: number) => createAdmin("system_admin", null, { id: ID[name], email: `system-${n}@example.test`, name: `Sam System ${n}`, passwordHash, createdAt: ago(61, n) });
  const systemInside = await system("systemInside", 1);
  const systemOutside = await system("systemOutside", 2);
  const systemElsewhere = await system("systemElsewhere", 3);

  const post = (name: Name, where: { id: string; buildingId: string }, fields: Parameters<typeof createPost>[1]) => createPost(where, { id: ID[name], body: `Body of ${name}`, ...fields });
  await post("post.old", issues, { unitId: unitB.id, title: "Home old boiler", status: "fixed", createdAt: ago(20) });
  await post("post.spanish", community, { unitId: unitB.id, title: "Fiesta en casa", body: "Todos invitados", titleEn: "Home party", bodyEn: "Everyone is invited", language: "es", createdAt: ago(4) });
  await post("post.open", issues, { unitId: unitA.id, title: "Home hallway light", status: "reported", createdAt: ago(3) });
  await post("post.bulletin", community, { adminId: tenantRep.id, title: "Home meeting Thursday", isPinned: true, createdAt: ago(2) });
  await post("post.organizing", organizing, { unitId: unitB.id, title: "Home rent strike plan", createdAt: ago(2, 10) });
  await post("post.mutualAid", mutualAid, { unitId: unitB.id, title: "Home soup to share", createdAt: ago(2, 20) });
  await post("post.adminOnly", issues, { unitId: unitA.id, title: "Home leak, for the rep only", status: "reported", visibility: "admin_only", createdAt: ago(1) });
  await post("post.repAdminOnly", community, { adminId: tenantRep.id, title: "Home note among reps", visibility: "admin_only", createdAt: ago(1, 10) });
  await post("post.toUnits", community, { unitId: unitA.id, title: "Home note to 2B", visibility: "units", recipients: { create: [{ unitId: unitB.id }] }, createdAt: ago(1, 20) });
  await post("post.draft", issues, { unitId: unitA.id, title: "Home draft about heat", visibility: "draft", createdAt: ago(1, 30) });

  const comment = (name: Name, postName: Name, fields: Parameters<typeof createComment>[1]) => createComment(ID[postName], { id: ID[name], ...fields });
  await comment("comment.unitB", "post.open", { unitId: unitB.id, body: "Home comment from 2B", createdAt: ago(2, 40) });
  await comment("comment.rep", "post.open", { adminId: tenantRep.id, body: "Home comment from the rep", createdAt: ago(2, 41) });
  await comment("comment.mgmt", "post.open", { adminId: mgmtRep.id, body: "Home comment from management", createdAt: ago(2, 42) });
  await comment("comment.system", "post.open", { adminId: systemInside.id, body: "Home comment from the system admin", createdAt: ago(2, 43) });
  await comment("comment.onAdminOnly", "post.adminOnly", { adminId: tenantRep.id, body: "Home reply for 1A only", createdAt: ago(0, -90) });
  await comment("comment.onToUnits", "post.toUnits", { unitId: unitB.id, body: "Home answer from 2B", createdAt: ago(0, -80) });
  await comment("comment.onOrganizing", "post.organizing", { unitId: unitA.id, body: "Home count me in", createdAt: ago(0, -70) });

  const thread = await prisma.reportThread.create({ data: { id: ID["thread.heat"], buildingId: home.id, title: "Home heat thread", createdAt: ago(6) } });
  await createReport(home.id, { id: ID["report.system"], adminId: systemInside.id, senderRole: "system_admin", recipient: "agency@example.test", subject: "Home letter from the platform", message: "Home message from the platform", createdAt: ago(8) });
  await createReport(home.id, { id: ID["report.rep"], adminId: tenantRep.id, senderRole: "tenant_rep", recipient: "landlord@example.test", subject: "Home letter from the association", message: "Home message from the rep", threadId: thread.id, copyToSender: true, createdAt: ago(7) });
  await createReport(home.id, { id: ID["report.unitB"], unitId: unitB.id, recipient: "landlord@example.test", subject: "Home mold complaint", message: "Home message from 2B", copyToSender: true, createdAt: ago(6) });
  await createReport(home.id, {
    id: ID["report.unitA"], unitId: unitA.id, recipient: "landlord@example.test", subject: "Home heat complaint", message: "Home message from 1A, see https://example.test/heat",
    status: "resolved", threadId: thread.id, copyToSender: true, copyToTenantRep: true, openTokenHash: sha("open-token-of-the-walk"), createdAt: ago(5),
  });
  await prisma.reportLink.create({ data: { id: ID["link.unitA"], reportId: ID["report.unitA"], tokenHash: sha("link-token-of-the-walk"), url: "https://example.test/heat" } });
  await prisma.emailEvent.createMany({
    data: [
      { reportId: ID["report.unitA"], kind: "open", agentClass: "automated", region: null, createdAt: ago(5, 1) },
      { reportId: ID["report.unitA"], kind: "open", agentClass: "mail_proxy", region: "US-NY", createdAt: ago(5, 30) },
      { reportId: ID["report.unitA"], kind: "click", agentClass: "browser", region: "US-NY", linkId: ID["link.unitA"], createdAt: ago(5, 31) },
    ],
  });
  await prisma.reportStatusChange.createMany({
    data: [
      { reportId: ID["report.unitA"], from: "opened", to: "replied", markedBy: "unit", createdAt: ago(4) },
      { reportId: ID["report.unitA"], from: "replied", to: "resolved", markedBy: "tenant_rep", createdAt: ago(3, 5) },
      { reportId: ID["report.unitA"], from: "resolved", to: "resolved", markedBy: "system_admin", createdAt: ago(3, 6) },
    ],
  });

  await vaultDocument("doc.unitA", { unitId: unitA.id, ownerSince: unitA.qrTokenCreatedAt }, home.id, 9);
  await vaultDocument("doc.unitB", { unitId: unitB.id, ownerSince: unitB.qrTokenCreatedAt }, home.id, 8);
  await vaultDocument("doc.reps", { audience: "reps" }, home.id, 7);
  await vaultDocument("doc.tenants", { audience: "tenants" }, home.id, 6);
  await vaultDocument("doc.everyone", { audience: "everyone" }, home.id, 5);
  await vaultDocument("doc.pendingRep", { audience: "tenants" }, home.id, 0, false);
  await vaultDocument("doc.pendingUnitA", { unitId: unitA.id, ownerSince: unitA.qrTokenCreatedAt }, home.id, 0, false);

  await createSkillListing(unitA, { id: ID["skill.unitA"], skills: ["repairs", "translation"], note: "Home: I fix bikes", updatedAt: ago(4) });
  // Left by the household that had 2B before its door code was replaced: shown to nobody.
  await createSkillListing(unitB, { id: ID["skill.unitB"], ownerSince: ago(300), skills: ["legal"], note: "Home: left behind", updatedAt: ago(300) });
  await createLocalResource(home.id, { id: ID["resource.hardware"], name: "Home hardware store", description: "Keys cut while you wait", phone: "212-555-0142", address: "3 Home Street", url: "https://example.test/hardware", createdAt: ago(12), updatedAt: ago(12) });
  await prisma.buildingRecord.create({ data: { id: ID["record.home"], buildingId: home.id, recordType: "hpd_violations", url: "https://example.test/home-hpd", label: "Home HPD record", createdAt: ago(60) } });

  const entry = (days: number, minutes: number, data: Omit<Parameters<typeof prisma.auditLogEntry.create>[0]["data"], "createdAt">) =>
    prisma.auditLogEntry.create({ data: { ...data, createdAt: ago(days, minutes) } });
  const byRep = { buildingId: home.id, actorRole: "tenant_rep", actorId: tenantRep.id };
  const bySystem = { buildingId: home.id, actorRole: "system_admin", actorId: systemInside.id };
  await entry(30, 0, { ...byRep, kind: "section_created", subjectId: community.id, details: { section: "Home community" } });
  await entry(29, 0, { ...byRep, kind: "role_granted", subjectId: mgmtRep.id, details: { role: { code: "mgmt_rep" } } });
  await entry(19, 0, { ...byRep, kind: "post_status_changed", postId: ID["post.old"], unitId: unitB.id, details: { author: { unit: "2B" }, from: { code: "reported" }, to: { code: "fixed" } } });
  await entry(10, 0, { ...byRep, kind: "unit_qr_rotated", unitId: unitC.id, subjectId: unitC.id, restricted: true, details: { unit: { unit: "3C" } } });
  await entry(9, 0, { ...bySystem, kind: "building_entered" });
  await entry(8, 0, { ...byRep, kind: "vault_audience_changed", subjectId: ID["doc.everyone"], details: { from: { code: "vault_reps" }, to: { code: "vault_everyone" } } });
  await entry(3, 5, { ...byRep, kind: "report_status_changed", unitId: unitA.id, subjectId: ID["report.unitA"], restricted: true, details: { sender: { unit: "1A" }, from: { code: "replied" }, to: { code: "resolved" } } });
  await entry(2, 1, { ...byRep, kind: "post_pinned", postId: ID["post.bulletin"], details: { author: { code: "tenant_rep" } } });
  await entry(2, 50, { ...byRep, kind: "comment_deleted", postId: ID["post.open"], unitId: unitA.id, details: { author: { unit: "1A" }, commenter: { code: "mgmt_rep" } } });
  await entry(1, 2, { ...bySystem, kind: "post_pinned", postId: ID["post.adminOnly"], unitId: unitA.id, restricted: true, details: { author: { unit: "1A" } } });
  await entry(12, 0, { buildingId: null, actorRole: "system_admin", actorId: systemOutside.id, kind: "signup_status_changed", subjectId: ID["signup.approved"], details: { from: { code: "pending" }, to: { code: "approved" } } });

  await prisma.buildingSignup.create({ data: { id: ID["signup.pending"], address: "7 Signup Street", contactName: "Pending Applicant", contactEmail: "pending@example.test", createdAt: ago(3) } });
  await prisma.buildingSignup.create({ data: { id: ID["signup.approved"], address: "8 Signup Street", contactName: "Approved Applicant", contactEmail: "approved@example.test", status: "approved", createdAt: ago(13) } });

  // The building next door. Every text of it carries the word "Otherside".
  const other = await createBuilding({ id: ID.other, name: "Otherside Towers", address: "9 Otherside Avenue", replyEmail: "otherside@example.test", createdAt: ago(40) });
  const otherIssues = await section("other.issues", { slug: "issues", name: "Otherside issues", hasIssueTracking: true, sortOrder: 1 });
  const otherOrganizing = await section("other.organizing", { slug: "organizing", name: "Otherside organizing", tenantOnly: true, sortOrder: 2 });
  const otherUnit = await createUnit(other.id, { id: ID["other.unit"], floor: 1, letter: "A", label: "1A", qrToken: "otherside-door-code-1a", firstName: "Otherside-first", email: "otherside-tenant@example.test", username: "otherside_1a", ...registered });
  const otherRep = await createAdmin("tenant_rep", other.id, { id: ID["other.rep"], email: "otherside-rep@example.test", name: "Otherside rep", passwordHash, autoForwardPosts: true, notifyDigest: true, createdAt: ago(39) });
  await createAdmin("mgmt_rep", other.id, { id: ID["other.mgmt"], email: "otherside-mgmt@example.test", name: "Otherside management", passwordHash, notifyDigest: true, createdAt: ago(38) });
  await post("other.post.open", otherIssues, { unitId: otherUnit.id, title: "Otherside lobby door", status: "reported", isPinned: true, createdAt: ago(3, 3) });
  await post("other.post.adminOnly", otherIssues, { unitId: otherUnit.id, title: "Otherside rent strike", visibility: "admin_only", createdAt: ago(2, 3) });
  await post("other.post.organizing", otherOrganizing, { unitId: otherUnit.id, title: "Otherside meeting", createdAt: ago(1, 3) });
  await comment("other.comment", "other.post.open", { unitId: otherUnit.id, body: "Otherside comment", createdAt: ago(1, 4) });
  await createReport(other.id, { id: ID["other.report"], unitId: otherUnit.id, recipient: "otherside-landlord@example.test", subject: "Otherside complaint", message: "Otherside message", createdAt: ago(4, 4) });
  await vaultDocument("other.doc.everyone", { audience: "everyone" }, other.id, 4);
  await vaultDocument("other.doc.reps", { audience: "reps" }, other.id, 3);
  await createSkillListing(otherUnit, { id: ID["other.skill"], skills: ["tech"], note: "Otherside: computers", updatedAt: ago(3) });
  await createLocalResource(other.id, { id: ID["other.resource"], name: "Otherside locksmith", createdAt: ago(11), updatedAt: ago(11) });
  await prisma.buildingRecord.create({ data: { id: ID["record.other"], buildingId: other.id, recordType: "hpd_violations", url: "https://example.test/otherside-hpd", label: "Otherside HPD record", createdAt: ago(40) } });
  await entry(5, 5, { buildingId: other.id, actorRole: "tenant_rep", actorId: otherRep.id, kind: "section_renamed", subjectId: otherIssues.id, details: { from: "Otherside repairs", to: "Otherside issues" } });

  return { home, unitA, unitB, tenantRep, mgmtRep, systemInside, systemOutside, systemElsewhere, other };
}

type Scene = Awaited<ReturnType<typeof buildScene>>;

// ─── The visitors ────────────────────────────────────────

const VISITORS = [
  { visitor: "anonymous", who: "a visitor with no session", signIn: async () => signOut() },
  { visitor: "unit-a", who: "unit 1A", signIn: (s: Scene) => signInAsUnit(s.unitA) },
  { visitor: "unit-b", who: "unit 2B, another unit of the building", signIn: (s: Scene) => signInAsUnit(s.unitB) },
  { visitor: "tenant-rep", who: "the tenant rep", signIn: (s: Scene) => signInAsAdmin(s.tenantRep) },
  { visitor: "mgmt-rep", who: "the management rep", signIn: (s: Scene) => signInAsAdmin(s.mgmtRep) },
  { visitor: "system-admin-inside", who: "a system admin who has entered the building", signIn: (s: Scene) => signInAsAdmin(s.systemInside, s.home.id) },
  { visitor: "system-admin-outside", who: "a system admin who has entered no building", signIn: (s: Scene) => signInAsAdmin(s.systemOutside) },
  { visitor: "system-admin-elsewhere", who: "a system admin who has entered the building next door", signIn: (s: Scene) => signInAsAdmin(s.systemElsewhere, s.other.id) },
] as const;
type Visitor = (typeof VISITORS)[number];

// ─── What is written down ────────────────────────────────

const SCENE_TIMES = new Set<string>();

/** Ids as the names of the scene's rows, and everything that differs from run to run as a placeholder. */
function steady(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => `<${NAME_OF.get(id) ?? "new id"}>`)
    .replace(/\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g, "<password hash>")
    .replace(/\b[0-9a-f]{16,64}\b/g, "<token>")
    .replace(/\/r\/([ol])\/[A-Za-z0-9_-]{20,}/g, "/r/$1/<token>")
    .replace(/"messageTags":\[[^\]]*\]/g, (tags) => tags.replace(/[\w-]{43}/g, "<tag>"))
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, (time) => (SCENE_TIMES.has(time) ? time : "<now>"));
}

const KEPT_TAGS = new Set(["a", "button", "input", "select", "option", "textarea", "img", "form", "h1", "h2", "h3", "h4", "label", "time", "li", "th", "td", "summary", "dialog"]);
const KEPT_ATTRIBUTES = new Set(["href", "name", "type", "value", "placeholder", "disabled", "checked", "selected", "aria-label", "aria-checked", "aria-current", "alt", "src", "action", "method", "role", "download", "open"]);

/**
 * A page as its visitor is shown it: its text, its links, its buttons and its form fields,
 * in order. How it is laid out and styled is left out, and so is everything a browser does
 * not draw.
 */
function drawn(html: string): string {
  return html
    .replace(/<(script|style|svg|template)\b[\s\S]*?<\/\1>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(\/?)([a-zA-Z0-9]+)((?:\s+[^\s"'>=]+(?:="[^"]*")?)*)\s*(\/?)>/g, (_, closing: string, tag: string, attributes: string) => {
      if (!KEPT_TAGS.has(tag)) return "\n";
      if (closing) return `</${tag}>\n`;
      const kept = [...attributes.matchAll(/\s+([^\s"'>=]+)(?:="([^"]*)")?/g)]
        .filter(([, name]) => KEPT_ATTRIBUTES.has(name))
        .map(([, name, value]) => (value === undefined || value === "" ? ` ${name}` : ` ${name}="${value}"`));
      return `\n<${tag}${kept.join("")}>`;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n+/g, "\n")
    .trim();
}

const TABLES = [
  "audit_log", "building_records", "building_signups", "buildings", "comments", "email_events", "images", "local_resources",
  "password_reset_tokens", "post_recipients", "posts", "report_links", "report_status_changes", "report_threads", "reports",
  "sections", "sessions", "skill_listings", "translations", "units", "vault_documents",
];

type Row = Record<string, unknown>;

/** Every row of the tables that existed before B7, and every admin account as what it is where. */
async function everything(): Promise<Map<string, Row>> {
  const rows = new Map<string, Row>();
  for (const table of TABLES) {
    for (const row of await prisma.$queryRawUnsafe<Row[]>(`SELECT * FROM "${table}"`)) rows.set(`${table} ${row.id ?? row.token_hash}`, row);
  }
  for (const account of await adminAccounts()) rows.set(`admin accounts ${account.id}`, account);
  return rows;
}

function changes(before: Map<string, Row>, after: Map<string, Row>): string[] {
  const lines: string[] = [];
  for (const [key, row] of after) {
    const table = key.slice(0, key.lastIndexOf(" "));
    const was = before.get(key);
    if (!was) lines.push(`+ ${table} ${JSON.stringify(row)}`);
    else if (JSON.stringify(was) !== JSON.stringify(row)) {
      const columns = Object.keys(row).filter((column) => JSON.stringify(was[column]) !== JSON.stringify(row[column]));
      lines.push(`~ ${table} ${JSON.stringify(row.id)} ${columns.map((column) => `${column}: ${JSON.stringify(was[column])} -> ${JSON.stringify(row[column])}`).join("; ")}`);
    }
  }
  for (const [key, row] of before) {
    if (!after.has(key)) lines.push(`- ${key.slice(0, key.lastIndexOf(" "))} ${JSON.stringify(row)}`);
  }
  return lines.map(steady).sort();
}

function emails(): string[] {
  const sent = sentEmails(send, sendBatch) as unknown as { from: string; to: string | string[]; replyTo?: string | string[]; subject: string; html: string }[];
  send.mockClear();
  sendBatch.mockClear();
  return sent
    .map((email) => steady(`email to ${[email.to].flat().join(", ")} from ${email.from}${email.replyTo ? ` reply-to ${[email.replyTo].flat().join(", ")}` : ""}: ${email.subject}\n${drawn(email.html)}`))
    .sort();
}

// ─── The walk ────────────────────────────────────────────

type Loaded = Awaited<ReturnType<typeof load>>;
type Params = Record<string, string>;
type Page = { path: string; frame: "root" | "admin"; draw: () => Promise<ReactNode> | ReactNode };
type Ask = { ask: string; request: () => Promise<Response> };

let app: Loaded;

/** Every page and route, loaded once the email key is set: @/lib/email reads it when it is first loaded. */
async function load() {
  vi.stubEnv("RESEND_API_KEY", "the-key-of-the-walk");
  vi.resetModules();
  const page = async <Props,>(module: Promise<{ default: (props: Props) => unknown }>) => (await module).default;
  return {
    prerender: (await import("react-dom/static")).prerender,
    getSession: (await import("@/lib/auth")).getSession,
    layouts: { root: await page(import("@/app/layout")), admin: await page(import("@/app/admin/layout")) },
    pages: {
      home: await page(import("@/app/page")),
      dashboard: await page(import("@/app/dashboard/page")),
      section: await page(import("@/app/section/[slug]/page")),
      post: await page(import("@/app/post/[id]/page")),
      postPrint: await page(import("@/app/post/[id]/print/page")),
      newPost: await page(import("@/app/new-post/page")),
      reports: await page(import("@/app/reports/page")),
      report: await page(import("@/app/reports/[id]/page")),
      reportPrint: await page(import("@/app/reports/[id]/print/page")),
      vault: await page(import("@/app/vault/page")),
      auditLog: await page(import("@/app/audit-log/page")),
      skills: await page(import("@/app/mutual-aid/skills/page")),
      resources: await page(import("@/app/mutual-aid/resources/page")),
      admin: await page(import("@/app/admin/page")),
      adminNotifications: await page(import("@/app/admin/notifications/page")),
      system: await page(import("@/app/admin/system/page")),
      systemBuildings: await page(import("@/app/admin/system/buildings/page")),
      systemBuilding: await page(import("@/app/admin/system/buildings/[buildingId]/page")),
    },
    // Drawn in the browser: here they are drawn as the server first sends them.
    clientPages: {
      "/settings": await page(import("@/app/settings/page")),
      "/send-report": await page(import("@/app/send-report/page")),
      "/admin/units": await page(import("@/app/admin/units/page")),
      "/admin/moderation": await page(import("@/app/admin/moderation/page")),
      "/admin/sections": await page(import("@/app/admin/sections/page")),
      "/admin/system/signups": await page(import("@/app/admin/system/signups/page")),
      "/admin/onboard": await page(import("@/app/admin/onboard/page")),
      "/admin/login": await page(import("@/app/admin/login/page")),
      "/login": await page(import("@/app/login/page")),
    },
    api: {
      posts: await import("@/app/api/posts/route"),
      post: await import("@/app/api/posts/[id]/route"),
      comments: await import("@/app/api/comments/route"),
      translate: await import("@/app/api/translate/route"),
      upload: await import("@/app/api/upload/route"),
      sendReport: await import("@/app/api/send-report/route"),
      report: await import("@/app/api/reports/[id]/route"),
      skills: await import("@/app/api/skills/route"),
      vaultUploads: await import("@/app/api/vault/uploads/route"),
      vaultComplete: await import("@/app/api/vault/[id]/complete/route"),
      vault: await import("@/app/api/vault/[id]/route"),
      settings: await import("@/app/api/settings/route"),
      sections: await import("@/app/api/sections/route"),
      buildingRecords: await import("@/app/api/building-records/route"),
      adminPosts: await import("@/app/api/admin/posts/route"),
      adminPost: await import("@/app/api/admin/posts/[id]/route"),
      moderate: await import("@/app/api/admin/posts/[id]/moderate/route"),
      adminComment: await import("@/app/api/admin/comments/[id]/route"),
      bulletin: await import("@/app/api/admin/bulletin/route"),
      adminSections: await import("@/app/api/admin/sections/route"),
      adminUnits: await import("@/app/api/admin/units/route"),
      rotate: await import("@/app/api/admin/units/[id]/rotate/route"),
      invite: await import("@/app/api/admin/invite-mgmt/route"),
      notificationSettings: await import("@/app/api/admin/notification-settings/route"),
      thread: await import("@/app/api/admin/reports/[id]/thread/route"),
      adminSkill: await import("@/app/api/admin/skills/[id]/route"),
      resources: await import("@/app/api/admin/resources/route"),
      resource: await import("@/app/api/admin/resources/[id]/route"),
      buildingsList: await import("@/app/api/admin/system/buildings-list/route"),
      stats: await import("@/app/api/admin/system/stats/route"),
      signups: await import("@/app/api/admin/system/signups/route"),
      switchBuilding: await import("@/app/api/admin/system/switch-building/route"),
      onboard: await import("@/app/api/admin/system/onboard/route"),
      lookupBbl: await import("@/app/api/admin/system/lookup-bbl/route"),
      digest: await import("@/app/api/cron/weekly-digest/route"),
      signInAdmin: await import("@/app/api/auth/admin/route"),
      signInTenant: await import("@/app/api/auth/tenant/route"),
      forgotPassword: await import("@/app/api/auth/forgot-password/route"),
      logout: await import("@/app/api/auth/logout/route"),
    },
  };
}

const params = <P extends Params>(values: P) => ({ params: Promise.resolve(values) });
const query = <Q extends Params>(values: Q) => ({ searchParams: Promise.resolve(values) });

function pages(): Page[] {
  const { pages: p, clientPages } = app;
  const root = (path: string, draw: Page["draw"]): Page => ({ path, frame: "root", draw });
  const admin = (path: string, draw: Page["draw"]): Page => ({ path, frame: "admin", draw });
  const posts: Name[] = ["post.open", "post.bulletin", "post.organizing", "post.mutualAid", "post.adminOnly", "post.repAdminOnly", "post.toUnits", "post.draft", "post.old", "post.spanish", "other.post.open", "other.post.adminOnly", "other.post.organizing"];
  const printed: Name[] = ["post.open", "post.organizing", "post.adminOnly", "post.toUnits", "post.draft", "other.post.open"];
  const reports: Name[] = ["report.unitA", "report.unitB", "report.rep", "report.system", "other.report"];
  return [
    root("/", () => p.home({}) as Promise<ReactNode>),
    root("/dashboard", () => p.dashboard({}) as Promise<ReactNode>),
    ...["issues", "community", "organizing", "mutual-aid", "no-such-section"].map((slug) =>
      root(`/section/${slug}`, () => p.section({ ...params({ slug }), ...query({}) }) as Promise<ReactNode>),
    ),
    root("/section/issues?status=reported", () => p.section({ ...params({ slug: "issues" }), ...query({ status: "reported" }) }) as Promise<ReactNode>),
    ...posts.map((name) => root(`/post/<${name}>`, () => p.post(params({ id: ID[name] })) as Promise<ReactNode>)),
    ...printed.map((name) => root(`/post/<${name}>/print`, () => p.postPrint(params({ id: ID[name] })) as Promise<ReactNode>)),
    root("/new-post", () => p.newPost(query({})) as Promise<ReactNode>),
    root("/new-post?section=organizing", () => p.newPost(query({ section: "organizing" })) as Promise<ReactNode>),
    root("/new-post?draft=<post.draft>", () => p.newPost(query({ draft: ID["post.draft"] })) as Promise<ReactNode>),
    root("/reports", () => p.reports({}) as Promise<ReactNode>),
    ...reports.map((name) => root(`/reports/<${name}>`, () => p.report(params({ id: ID[name] })) as Promise<ReactNode>)),
    ...(["report.unitA", "report.rep", "other.report"] as const).map((name) => root(`/reports/<${name}>/print`, () => p.reportPrint(params({ id: ID[name] })) as Promise<ReactNode>)),
    root("/vault", () => p.vault({}) as Promise<ReactNode>),
    root("/audit-log", () => p.auditLog(query({})) as Promise<ReactNode>),
    root("/audit-log?page=2", () => p.auditLog(query({ page: "2" })) as Promise<ReactNode>),
    root("/mutual-aid/skills", () => p.skills({}) as Promise<ReactNode>),
    root("/mutual-aid/resources", () => p.resources({}) as Promise<ReactNode>),
    admin("/admin", () => p.admin({}) as Promise<ReactNode>),
    admin("/admin/notifications", () => p.adminNotifications({}) as Promise<ReactNode>),
    admin("/admin/system", () => p.system({}) as Promise<ReactNode>),
    admin("/admin/system/buildings", () => p.systemBuildings({}) as Promise<ReactNode>),
    admin("/admin/system/buildings/<home>", () => p.systemBuilding(params({ buildingId: ID.home })) as Promise<ReactNode>),
    admin("/admin/system/buildings/<other>", () => p.systemBuilding(params({ buildingId: ID.other })) as Promise<ReactNode>),
    ...Object.entries(clientPages).map(([path, component]) =>
      (path.startsWith("/admin") ? admin : root)(path, () => createElement(component as () => ReactNode)),
    ),
  ];
}

/** The page inside the layouts Next.js puts around it, as HTML; or where it sent its visitor instead. */
async function draw({ path, frame, draw: page }: Page): Promise<string> {
  at.pathname = path.split("?")[0].replace(/<([^>]+)>/g, (_, name: Name) => ID[name]);
  try {
    const inner = await page();
    // The landing page draws a skyline in WebGL: that it is shown is all that is written down.
    if (path === "/") return "the landing page";
    const framed = frame === "admin" ? ((await app.layouts.admin({ children: inner })) as ReactNode) : inner;
    const { prelude } = await app.prerender((await app.layouts.root({ children: framed })) as ReactNode);
    return steady(drawn(await new Response(prelude as ReadableStream).text()));
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (digest === "NEXT_HTTP_ERROR_FALLBACK;404") return "not found";
    const redirect = /^NEXT_REDIRECT;[a-z]+;([^;]+);/.exec(digest);
    if (redirect) return `sent to ${redirect[1]}`;
    throw error;
  }
}

function asks(visitor: Visitor): Ask[] {
  const { api } = app;
  const json = (path: string, method: string, body?: unknown) => apiRequest(path, { method, body });
  const id = (name: Name) => params({ id: ID[name] });
  const text = { title: "A new post of the walk", content: "Written during the walk" };
  const resource = { name: "Walk bakery", description: "Bread", phone: "212-555-0177", address: "5 Home Street", url: "https://example.test/bakery" };
  const ask = (name: string, request: Ask["request"]): Ask => ({ ask: name, request });

  const post = (label: string, body: object) => ask(`POST /api/posts ${label}`, () => api.posts.POST(json("/api/posts", "POST", { ...text, ...body })));
  const comment = (name: Name) => ask(`POST /api/comments on <${name}>`, () => api.comments.POST(json("/api/comments", "POST", { postId: ID[name], content: "A comment of the walk" })));
  const translate = (sourceType: string, name: Name, toLang = "en") =>
    ask(`POST /api/translate ${sourceType} of <${name}> to ${toLang}`, () => api.translate.POST(json("/api/translate", "POST", { toLang, sourceType, sourceId: ID[name] })));
  const download = (name: Name) => ask(`GET /api/vault/<${name}>`, () => api.vault.GET(json(`/api/vault/${ID[name]}`, "GET"), id(name)));
  const mark = (name: Name, status: string) => ask(`PATCH /api/reports/<${name}> ${status}`, () => api.report.PATCH(json(`/api/reports/${ID[name]}`, "PATCH", { status }), id(name)));
  const patchPost = (name: Name, body: object) => ask(`PATCH /api/admin/posts/<${name}> ${JSON.stringify(body)}`, () => api.adminPost.PATCH(json(`/api/admin/posts/${ID[name]}`, "PATCH", body), id(name)));
  const moderate = (name: Name, body: object) => ask(`PATCH /api/admin/posts/<${name}>/moderate ${JSON.stringify(body)}`, () => api.moderate.PATCH(json(`/api/admin/posts/${ID[name]}/moderate`, "PATCH", body), id(name)));
  const section = (method: "PUT" | "POST", body: Record<string, unknown>) =>
    ask(`${method} /api/admin/sections ${steady(JSON.stringify(body))}`, () => api.adminSections[method](json("/api/admin/sections", method, body)));
  const thread = (name: Name, body: object) => ask(`PATCH /api/admin/reports/<${name}>/thread ${steady(JSON.stringify(body))}`, () => api.thread.PATCH(json(`/api/admin/reports/${ID[name]}/thread`, "PATCH", body), id(name)));
  const settings = (body: object) => ask(`PATCH /api/admin/notification-settings ${steady(JSON.stringify(body))}`, () => api.notificationSettings.PATCH(json("/api/admin/notification-settings", "PATCH", body)));
  const enter = (label: string, buildingId: string | null) => ask(`POST /api/admin/system/switch-building ${label}`, () => api.switchBuilding.POST(json("/api/admin/system/switch-building", "POST", { buildingId })));

  return [
    ask("GET /api/settings", () => api.settings.GET()),
    ask("GET /api/sections", () => api.sections.GET()),
    ask("GET /api/building-records?type=hpd_violations", () => api.buildingRecords.GET(json("/api/building-records?type=hpd_violations", "GET"))),
    ask("GET /api/building-records?type=rent_stabilization&buildingId=<other>", () => api.buildingRecords.GET(json(`/api/building-records?type=rent_stabilization&buildingId=${ID.other}`, "GET"))),
    ask("GET /api/admin/posts", () => api.adminPosts.GET()),
    ask("GET /api/admin/units", () => api.adminUnits.GET()),
    ask("GET /api/admin/system/buildings-list", () => api.buildingsList.GET()),
    ask("GET /api/admin/system/stats", () => api.stats.GET()),
    ask("GET /api/admin/system/signups", () => api.signups.GET()),
    ...(["doc.unitA", "doc.unitB", "doc.reps", "doc.tenants", "doc.everyone", "doc.pendingRep", "other.doc.everyone"] as const).map(download),

    post("in an open section", { sectionId: ID["home.issues"] }),
    post("for the tenant rep only", { sectionId: ID["home.community"], visibility: "admin_only" }),
    post("in a tenant-only section", { sectionId: ID["home.organizing"] }),
    post("in a mutual-aid section", { sectionId: ID["home.mutualAid"] }),
    post("for unit 3C", { sectionId: ID["home.community"], visibility: "units", recipientUnitIds: [ID.unitC] }),
    post("as a draft", { sectionId: ID["home.issues"], visibility: "draft" }),
    post("in the building next door", { sectionId: ID["other.issues"] }),
    ask("PUT /api/posts/<post.draft> to post it", () => api.post.PUT(json(`/api/posts/${ID["post.draft"]}`, "PUT", { ...text, sectionId: ID["home.issues"], visibility: "building" }), id("post.draft"))),
    ask("DELETE /api/posts/<post.draft>", () => api.post.DELETE(json(`/api/posts/${ID["post.draft"]}`, "DELETE"), id("post.draft"))),
    ask("DELETE /api/posts/<post.open>", () => api.post.DELETE(json(`/api/posts/${ID["post.open"]}`, "DELETE"), id("post.open"))),
    ...(["post.open", "post.organizing", "post.adminOnly", "post.toUnits", "post.draft", "other.post.open"] as const).map(comment),
    translate("post_title", "post.adminOnly"),
    translate("post_title", "post.organizing"),
    translate("post_body", "post.spanish", "fr"),
    translate("comment_body", "comment.mgmt"),
    translate("comment_body", "comment.onAdminOnly"),
    translate("post_title", "other.post.open"),
    ask("POST /api/upload without a file", () => api.upload.POST(new Request("http://localhost:3000/api/upload", { method: "POST", body: new FormData() }))),
    ask("POST /api/send-report", () =>
      api.sendReport.POST(json("/api/send-report", "POST", { to: "landlord@example.test", subject: "A report of the walk", message: "No heat, see https://example.test/walk", ccTenantRep: true })),
    ),
    mark("report.unitA", "unresolved"),
    mark("report.rep", "replied"),
    mark("other.report", "replied"),
    ask("PUT /api/skills", () => api.skills.PUT(json("/api/skills", "PUT", { skills: ["tech"], note: "Phones and laptops" }))),
    ask("DELETE /api/skills", () => api.skills.DELETE()),
    ask("POST /api/vault/uploads", () => api.vaultUploads.POST(json("/api/vault/uploads", "POST", { title: "Walk letter.pdf", contentType: "application/pdf", size: 2000, audience: "everyone" }))),
    ask("POST /api/vault/<doc.pendingRep>/complete", () => api.vaultComplete.POST(json(`/api/vault/${ID["doc.pendingRep"]}/complete`, "POST"), id("doc.pendingRep"))),
    ask("POST /api/vault/<doc.pendingUnitA>/complete", () => api.vaultComplete.POST(json(`/api/vault/${ID["doc.pendingUnitA"]}/complete`, "POST"), id("doc.pendingUnitA"))),
    ask("PATCH /api/vault/<doc.reps> for everyone", () => api.vault.PATCH(json(`/api/vault/${ID["doc.reps"]}`, "PATCH", { audience: "everyone" }), id("doc.reps"))),
    ask("PATCH /api/vault/<doc.unitA> for everyone", () => api.vault.PATCH(json(`/api/vault/${ID["doc.unitA"]}`, "PATCH", { audience: "everyone" }), id("doc.unitA"))),
    ...(["doc.tenants", "doc.reps", "doc.unitA", "other.doc.everyone"] as const).map((name) => ask(`DELETE /api/vault/<${name}>`, () => api.vault.DELETE(json(`/api/vault/${ID[name]}`, "DELETE"), id(name)))),
    ask("PATCH /api/settings a phone number", () => api.settings.PATCH(json("/api/settings", "PATCH", { phone: "212-555-0100" }))),
    ask("PATCH /api/settings a new password", () => api.settings.PATCH(json("/api/settings", "PATCH", { currentPassword: PASSWORD, newPassword: "another-password-of-the-walk" }))),

    patchPost("post.open", { isPinned: true }),
    patchPost("post.open", { status: "acknowledged" }),
    patchPost("post.adminOnly", { status: "fixed" }),
    patchPost("post.mutualAid", { status: "fixed" }),
    patchPost("post.toUnits", { isPinned: true }),
    patchPost("other.post.open", { isPinned: false }),
    moderate("post.old", { action: "pin" }),
    moderate("post.old", { action: "status", value: "unresolved" }),
    moderate("post.old", { action: "delete" }),
    ask("DELETE /api/admin/posts/<post.organizing>", () => api.adminPost.DELETE(json(`/api/admin/posts/${ID["post.organizing"]}`, "DELETE"), id("post.organizing"))),
    ...(["comment.mgmt", "comment.onAdminOnly", "comment.onToUnits", "other.comment"] as const).map((name) =>
      ask(`DELETE /api/admin/comments/<${name}>`, () => api.adminComment.DELETE(json(`/api/admin/comments/${ID[name]}`, "DELETE"), id(name))),
    ),
    ask("POST /api/admin/bulletin", () => api.bulletin.POST(json("/api/admin/bulletin", "POST", { title: "A bulletin of the walk", content: "Water off at noon", sectionId: ID["home.community"] }))),
    ask("POST /api/admin/bulletin in a tenant-only section", () => api.bulletin.POST(json("/api/admin/bulletin", "POST", { title: "A bulletin of the walk", content: "Meeting", sectionId: ID["home.organizing"] }))),
    section("PUT", { id: ID["home.community"], name: "Home community hall" }),
    section("PUT", { id: ID["home.issues"], tenantOnly: true }),
    section("PUT", { id: ID["home.organizing"], tenantOnly: false }),
    section("PUT", { id: ID["other.issues"], name: "Taken over" }),
    section("POST", { name: "Parking", slug: "parking" }),
    section("POST", { name: "Legal fund", slug: "legal-fund", tenantOnly: true }),
    section("POST", { name: "Swap shelf", slug: "swap-shelf", mutualAid: true }),
    ask("POST /api/admin/units/<unitA>/rotate", () => api.rotate.POST(json(`/api/admin/units/${ID.unitA}/rotate`, "POST"), id("unitA"))),
    ask("POST /api/admin/units/<other.unit>/rotate", () => api.rotate.POST(json(`/api/admin/units/${ID["other.unit"]}/rotate`, "POST"), id("other.unit"))),
    ask("POST /api/admin/invite-mgmt a new address", () => api.invite.POST(json("/api/admin/invite-mgmt", "POST", { email: "New-Manager@example.test", name: "Nell Newcomer" }))),
    // The management rep of the building the visitor is in. (Since B7 the address of an admin
    // of another building is given a role in this one, where it was refused: tests/b7-*.test.ts.)
    ask("POST /api/admin/invite-mgmt the address of the building's management rep", () =>
      api.invite.POST(json("/api/admin/invite-mgmt", "POST", { email: visitor.visitor === "system-admin-elsewhere" ? "otherside-mgmt@example.test" : "mgmt@example.test" })),
    ),
    ask("POST /api/admin/invite-mgmt the address of a system admin", () => api.invite.POST(json("/api/admin/invite-mgmt", "POST", { email: "system-2@example.test" }))),
    settings({ autoForwardPosts: false }),
    settings({ autoForwardSections: [ID["home.issues"]] }),
    settings({ autoForwardSections: [ID["home.organizing"]] }),
    settings({ notifyDigest: false }),
    thread("report.unitB", { title: "Mold" }),
    thread("report.unitB", { threadId: ID["thread.heat"] }),
    thread("report.unitA", { threadId: null }),
    thread("other.report", { title: "Taken over" }),
    ask("DELETE /api/admin/skills/<skill.unitA>", () => api.adminSkill.DELETE(json(`/api/admin/skills/${ID["skill.unitA"]}`, "DELETE"), id("skill.unitA"))),
    ask("DELETE /api/admin/skills/<other.skill>", () => api.adminSkill.DELETE(json(`/api/admin/skills/${ID["other.skill"]}`, "DELETE"), id("other.skill"))),
    ask("POST /api/admin/resources", () => api.resources.POST(json("/api/admin/resources", "POST", resource))),
    ask("PUT /api/admin/resources/<resource.hardware>", () => api.resource.PUT(json(`/api/admin/resources/${ID["resource.hardware"]}`, "PUT", resource), id("resource.hardware"))),
    ask("DELETE /api/admin/resources/<resource.hardware>", () => api.resource.DELETE(json(`/api/admin/resources/${ID["resource.hardware"]}`, "DELETE"), id("resource.hardware"))),
    ask("DELETE /api/admin/resources/<other.resource>", () => api.resource.DELETE(json(`/api/admin/resources/${ID["other.resource"]}`, "DELETE"), id("other.resource"))),

    ask("PATCH /api/admin/system/signups", () => api.signups.PATCH(json("/api/admin/system/signups", "PATCH", { id: ID["signup.pending"], status: "approved" }))),
    ask("POST /api/admin/system/lookup-bbl", () => api.lookupBbl.POST(json("/api/admin/system/lookup-bbl", "POST", { address: "1 Home Street", borough: "manhattan" }))),
    ask("POST /api/admin/system/onboard", () =>
      api.onboard.POST(
        json("/api/admin/system/onboard", "POST", {
          name: "Walk Court", address: "12 Walk Court", borough: "manhattan", zip: "10027", floors: 2, totalUnits: 3,
          tenantRepName: "Wanda Walker", tenantRepEmail: "Walk-Rep@example.test", tenantRepPassword: PASSWORD,
        }),
      ),
    ),
    // Asked of everyone but the two kinds of admin that belong to a building: before B7 they
    // were refused whatever they asked, and since B7 this is how an admin with a role in
    // several buildings goes from one to the other (tests/b7-*.test.ts).
    ...(visitor.visitor === "tenant-rep" || visitor.visitor === "mgmt-rep" ? [] : [enter("the building next door", ID.other), enter("the building", ID.home), enter("no building", null)]),
    ask("POST /api/auth/logout", () => api.logout.POST()),
  ];
}

/** What only a visitor with no session is asked: signing in, a forgotten password, the weekly digest. */
function asksOfAVisitor(): Ask[] {
  const { api } = app;
  const ask = (name: string, request: Ask["request"]): Ask => ({ ask: name, request });
  const admin = (label: string, email: string, password = PASSWORD) =>
    ask(`POST /api/auth/admin ${label}`, () => api.signInAdmin.POST(apiRequest("/api/auth/admin", { body: { email, password } })));
  const tenant = (label: string, username: string, password = PASSWORD) =>
    ask(`POST /api/auth/tenant ${label}`, () => api.signInTenant.POST(apiRequest("/api/auth/tenant", { body: { username, password } })));
  const forgot = (label: string, email: string) => ask(`POST /api/auth/forgot-password ${label}`, () => api.forgotPassword.POST(apiRequest("/api/auth/forgot-password", { body: { email } })));
  const digest = (label: string, authorization?: string) =>
    ask(`GET /api/cron/weekly-digest ${label}`, () => api.digest.GET(apiRequest("/api/cron/weekly-digest", { headers: authorization ? { authorization } : {} })));
  return [
    admin("as the tenant rep", "rep@example.test"),
    admin("as the management rep", "Mgmt@Example.test"),
    admin("as a system admin", "system-1@example.test"),
    admin("with a wrong password", "rep@example.test", "not-the-password"),
    admin("with a unit's address", "unit-1a@example.test"),
    tenant("as unit 1A, by username", "home_1a"),
    tenant("as unit 1A, by address", "unit-1a@example.test"),
    tenant("as the tenant rep, by address", "rep@example.test"),
    tenant("as the management rep, by address", "mgmt@example.test"),
    tenant("as a system admin, by address", "system-2@example.test"),
    tenant("with a wrong password", "home_1a", "not-the-password"),
    forgot("for a unit", "unit-1a@example.test"),
    forgot("for the tenant rep", "rep@example.test"),
    forgot("for the management rep", "mgmt@example.test"),
    forgot("for nobody", "nobody@example.test"),
    digest("without the secret"),
    digest("with the secret", "Bearer the-cron-secret-of-the-walk"),
  ];
}

async function answer(response: Response): Promise<string> {
  const body = await response.text();
  const headers = ["content-type", "content-disposition", "location"].flatMap((name) => (response.headers.get(name) && !response.headers.get(name)?.startsWith("application/json") ? [`${name}: ${response.headers.get(name)}`] : []));
  return steady([`${response.status}`, ...headers, body].join("\n"));
}

/** The whole record of one visitor. */
async function walk(visitor: Visitor): Promise<string> {
  const lines: string[] = [`# What ${visitor.who} is answered`, ""];
  let scene = await buildScene();
  await visitor.signIn(scene);

  const session = (await app.getSession()) as SessionData;
  lines.push("## Who the server takes this visitor for", steady(JSON.stringify(session && inTheWordsOfBefore(session), null, 1)), "");
  if (session?.type === "admin") lines.push("## The navigation of the building's admin pages", adminNavFor(session).join("\n"), "");

  for (const page of pages()) {
    lines.push(`## ${page.path}`, await draw(page), "");
  }

  for (const { ask, request } of [...(visitor.visitor === "anonymous" ? asksOfAVisitor() : []), ...asks(visitor)]) {
    const before = await everything();
    const response = await request();
    await runAfterResponse();
    const changed = changes(before, await everything());
    const sent = emails();
    lines.push(`## ${ask}`, await answer(response), ...changed, ...sent, "");

    // Every request is made of the scene as it was built: what one changed, the next does not find.
    if (changed.length > 0 || sent.length > 0) {
      scene = await buildScene();
      await visitor.signIn(scene);
    }
  }
  return `${lines.join("\n")}\n`;
}

describe.runIf(MODE === "check" || MODE === "record")("what every page and route answers, as before phase B7", () => {
  beforeAll(async () => {
    passwordHash = await passwordHashFor(PASSWORD);
    app = await load();
    for (let day = 0; day <= 400; day++) for (let minute = -120; minute <= 120; minute++) SCENE_TIMES.add(ago(day, minute).toISOString());
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.stubEnv("TZ", "America/New_York");
    vi.stubEnv("VAULT_READ_WRITE_TOKEN", VAULT_TOKEN);
    vi.stubEnv("CRON_SECRET", "the-cron-secret-of-the-walk");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test");
    // Nothing reaches the network: the public records of the city are asked for and not answered.
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("The walk reaches no network"));
    acceptEmail(send, sendBatch);
    forgetAfterResponse();
    return () => void vi.useRealTimers();
  });

  it.each(VISITORS)("$who", { timeout: 900_000 }, async (visitor) => {
    const record = withoutWhatB7Added(await walk(visitor));
    const kept = join(RECORDS, `${visitor.visitor}.txt`);
    const now = join(RECORDS, `${visitor.visitor}.now.txt`);

    if (MODE === "record") {
      mkdirSync(RECORDS, { recursive: true });
      writeFileSync(kept, record);
      return;
    }
    const before = existsSync(kept) ? readFileSync(kept, "utf8") : "";
    if (record !== before) writeFileSync(now, record);
    expect(record === before, `What ${visitor.who} is answered differs from ${kept}: compare it with ${now}`).toBe(true);
  });
});
