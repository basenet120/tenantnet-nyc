import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as sendBulletin } from "@/app/api/admin/bulletin/route";
import { DELETE as deleteComment } from "@/app/api/admin/comments/[id]/route";
import { POST as inviteMgmtRep } from "@/app/api/admin/invite-mgmt/route";
import { PATCH as saveNotificationSettings } from "@/app/api/admin/notification-settings/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { DELETE as deletePost, PATCH as updatePost } from "@/app/api/admin/posts/[id]/route";
import { POST as addSection, PUT as updateSection } from "@/app/api/admin/sections/route";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { PATCH as updateSignup } from "@/app/api/admin/system/signups/route";
import { POST as switchBuilding } from "@/app/api/admin/system/switch-building/route";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { PATCH as updateSettings } from "@/app/api/settings/route";
import AuditLogPage from "@/app/audit-log/page";
import { appStrings } from "@/i18n/strings";
import { AUDIT_PAGE_SIZE, audited, auditWording, canReadAuditLog, newYorkTime, readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { acceptAuditEntries, auditEntries as recorded, auditEntry as entry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { NOT_FOUND, pageText, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

cheapPasswordHashing();

const PUBLIC_TITLE = "Hallway light is out";
const PRIVATE_TITLE = "Rent strike meeting";
const BULLETIN_TITLE = "Water off on Tuesday";

// Nothing an entry or the page may ever hold: who the admins are, and who lives where.
const PEOPLE = ["rep@example.test", "Robin Rep", "manager@example.test", "Pat Manager", "system@example.test", "Sam System", "Adalheid", "Lovelace-Tenant", "adalheid@example.test"];

/**
 * One building: units 1A and 2B, a tenant rep, a management rep, and a system admin who
 * belongs to none. 1A wrote a public and a private post; the tenant rep wrote a bulletin.
 */
async function oneBuilding(name = "Home House", other = "") {
  const building = await createBuilding({ name });
  const section = await createSection(building.id, { name: "Maintenance", slug: "maintenance", description: "Repairs", hasIssueTracking: true, sortOrder: 1 });
  const unitA = await createUnit(building.id, { label: "1A", firstName: "Adalheid", lastName: "Lovelace-Tenant", email: `${other}adalheid@example.test` });
  const unitB = await createUnit(building.id, { label: "2B" });
  const tenantRep = await createAdmin("tenant_rep", building.id, { email: `${other}rep@example.test`, name: "Robin Rep", passwordHash: await passwordHashFor("the-rep-password") });
  const mgmtRep = await createAdmin("mgmt_rep", building.id, { email: `${other}manager@example.test`, name: "Pat Manager" });
  const systemAdmin = await createAdmin("system_admin", null, { email: `${other}system@example.test`, name: "Sam System" });
  const publicPost = await createPost(section, { unitId: unitA.id, title: PUBLIC_TITLE, status: "reported" });
  const privatePost = await createPost(section, { unitId: unitA.id, title: PRIVATE_TITLE, status: "reported", visibility: "admin_only" });
  const pinnedPost = await createPost(section, { unitId: unitB.id, title: "Pinned by the rep", isPinned: true });
  const bulletin = await createPost(section, { adminId: tenantRep.id, title: BULLETIN_TITLE });
  const comment = await createComment(publicPost.id, { unitId: unitB.id, body: "Mine too" });
  const repComment = await createComment(privatePost.id, { adminId: tenantRep.id, body: "Noted" });
  return { building, section, unitA, unitB, tenantRep, mgmtRep, systemAdmin, publicPost, privatePost, pinnedPost, bulletin, comment, repComment };
}

type Fixture = Awaited<ReturnType<typeof oneBuilding>>;

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const patchPost = (id: string, body: unknown) => updatePost(apiRequest("/api/admin/posts/x", { method: "PATCH", body }), withId(id));
const moderate = (id: string, action: string, value?: string) =>
  moderatePost(apiRequest("/api/admin/posts/x/moderate", { method: "PATCH", body: { action, value } }), withId(id));
const removePost = (id: string) => deletePost(apiRequest("/api/admin/posts/x", { method: "DELETE" }), withId(id));
const removeComment = (id: string) => deleteComment(apiRequest("/api/admin/comments/x", { method: "DELETE" }), withId(id));
const rotate = (id: string) => rotateQrCode(apiRequest("/api/admin/units/x/rotate", { method: "POST" }), withId(id));
const putSection = (body: unknown) => updateSection(apiRequest("/api/admin/sections", { method: "PUT", body }));
const enter = (buildingId: string | null) => switchBuilding(apiRequest("/api/admin/system/switch-building", { body: { buildingId } }));
const setSignupStatus = (id: string, status: string) => updateSignup(apiRequest("/api/admin/system/signups", { method: "PATCH", body: { id, status } }));

const UNIT_1A = { unit: "1A" };
const UNIT_2B = { unit: "2B" };

type Action = {
  action: string;
  request: (f: Fixture) => Promise<Response>;
  /** The entries the action leaves, apart from the building and the actor, which are the same for all. */
  entries: (f: Fixture) => Record<string, unknown>[];
};

/** Each thing the log records, done by the route that does it. */
const ACTIONS: Action[] = [
  {
    action: "DELETE /api/admin/posts/[id]",
    request: (f) => removePost(f.publicPost.id),
    entries: (f) => [entry({ kind: "post_deleted", postId: f.publicPost.id, unitId: f.unitA.id, details: { author: UNIT_1A } })],
  },
  {
    action: "PATCH /api/admin/posts/[id]/moderate (delete), on a private post",
    request: (f) => moderate(f.privatePost.id, "delete"),
    entries: (f) => [entry({ kind: "post_deleted", postId: f.privatePost.id, unitId: f.unitA.id, restricted: true, details: { author: UNIT_1A } })],
  },
  {
    action: "DELETE /api/admin/posts/[id], on a bulletin",
    request: (f) => removePost(f.bulletin.id),
    entries: (f) => [entry({ kind: "post_deleted", postId: f.bulletin.id, details: { author: { code: "tenant_rep" } } })],
  },
  {
    action: "DELETE /api/admin/comments/[id]",
    request: (f) => removeComment(f.comment.id),
    entries: (f) => [
      entry({ kind: "comment_deleted", postId: f.publicPost.id, unitId: f.unitA.id, subjectId: f.comment.id, details: { author: UNIT_1A, commenter: UNIT_2B } }),
    ],
  },
  {
    action: "DELETE /api/admin/comments/[id], an admin's comment on a private post",
    request: (f) => removeComment(f.repComment.id),
    entries: (f) => [
      entry({
        kind: "comment_deleted",
        postId: f.privatePost.id,
        unitId: f.unitA.id,
        subjectId: f.repComment.id,
        restricted: true,
        details: { author: UNIT_1A, commenter: { code: "tenant_rep" } },
      }),
    ],
  },
  {
    action: "PATCH /api/admin/posts/[id] (status)",
    request: (f) => patchPost(f.publicPost.id, { status: "fixed" }),
    entries: (f) => [
      entry({ kind: "post_status_changed", postId: f.publicPost.id, unitId: f.unitA.id, details: { author: UNIT_1A, from: { code: "reported" }, to: { code: "fixed" } } }),
    ],
  },
  {
    action: "PATCH /api/admin/posts/[id]/moderate (status), on a post that had none",
    request: (f) => moderate(f.bulletin.id, "status", "acknowledged"),
    entries: (f) => [
      entry({ kind: "post_status_changed", postId: f.bulletin.id, details: { author: { code: "tenant_rep" }, from: { code: "none" }, to: { code: "acknowledged" } } }),
    ],
  },
  {
    action: "PATCH /api/admin/posts/[id] (pin)",
    request: (f) => patchPost(f.publicPost.id, { isPinned: true }),
    entries: (f) => [entry({ kind: "post_pinned", postId: f.publicPost.id, unitId: f.unitA.id, details: { author: UNIT_1A } })],
  },
  {
    action: "PATCH /api/admin/posts/[id] (unpin)",
    request: (f) => patchPost(f.pinnedPost.id, { isPinned: false }),
    entries: (f) => [entry({ kind: "post_unpinned", postId: f.pinnedPost.id, unitId: f.unitB.id, details: { author: UNIT_2B } })],
  },
  {
    action: "PATCH /api/admin/posts/[id]/moderate (pin), on a private post",
    request: (f) => moderate(f.privatePost.id, "pin"),
    entries: (f) => [entry({ kind: "post_pinned", postId: f.privatePost.id, unitId: f.unitA.id, restricted: true, details: { author: UNIT_1A } })],
  },
  {
    action: "PATCH /api/admin/posts/[id]/moderate (unpin)",
    request: (f) => moderate(f.pinnedPost.id, "unpin"),
    entries: (f) => [entry({ kind: "post_unpinned", postId: f.pinnedPost.id, unitId: f.unitB.id, details: { author: UNIT_2B } })],
  },
  {
    action: "POST /api/admin/invite-mgmt",
    request: () => inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body: { email: "new-manager@example.test", name: "Nat Newcomer" } })),
    entries: () => [entry({ kind: "role_granted", subjectId: expect.any(String), details: { role: { code: "mgmt_rep" } } })],
  },
  {
    action: "POST /api/admin/units/[id]/rotate",
    request: (f) => rotate(f.unitA.id),
    entries: (f) => [entry({ kind: "unit_qr_rotated", unitId: f.unitA.id, subjectId: f.unitA.id, restricted: true, details: { unit: UNIT_1A } })],
  },
  {
    action: "POST /api/admin/sections",
    request: () => addSection(apiRequest("/api/admin/sections", { body: { name: "Parking", slug: "parking" } })),
    entries: () => [entry({ kind: "section_created", subjectId: expect.any(String), details: { section: "Parking" } })],
  },
  {
    action: "PUT /api/admin/sections (a new name)",
    request: (f) => putSection({ id: f.section.id, name: "Repairs" }),
    entries: (f) => [entry({ kind: "section_renamed", subjectId: f.section.id, details: { from: "Maintenance", to: "Repairs" } })],
  },
  {
    action: "PUT /api/admin/sections (its settings)",
    request: (f) => putSection({ id: f.section.id, hasIssueTracking: false, sortOrder: 7 }),
    entries: (f) => [entry({ kind: "section_updated", subjectId: f.section.id, details: { section: "Maintenance" } })],
  },
];

const ADMINS_WHO_ACT = [
  { role: "tenant_rep", who: "the tenant rep" },
  { role: "system_admin", who: "a system admin who has entered the building" },
] as const;

async function signInAs(f: Fixture, role: "tenant_rep" | "mgmt_rep" | "system_admin" | "unitA" | "unitB" | "anonymous") {
  if (role === "tenant_rep") return (await signInAsAdmin(f.tenantRep), f.tenantRep.id);
  if (role === "mgmt_rep") return (await signInAsAdmin(f.mgmtRep), f.mgmtRep.id);
  if (role === "system_admin") return (await signInAsAdmin(f.systemAdmin, f.building.id), f.systemAdmin.id);
  if (role === "unitA") return (await signInAsUnit(f.unitA), f.unitA.id);
  if (role === "unitB") return (await signInAsUnit(f.unitB), f.unitB.id);
  signOut();
  return null;
}

describe.each(ADMINS_WHO_ACT)("an action by $who", ({ role }) => {
  it.each(ACTIONS)("$action is recorded once, in the building, under the admin's role", async ({ request, entries }) => {
    const f = await oneBuilding();
    const actorId = await signInAs(f, role);

    const response = await request(f);

    expect(response.status).toBeLessThan(300);
    expect(await recorded()).toEqual(entries(f).map((expected) => ({ ...expected, buildingId: f.building.id, actorRole: role, actorId })));
  });
});

describe.each([
  { role: "mgmt_rep", who: "a management rep", status: 403 },
  { role: "unitA", who: "a unit", status: 401 },
  { role: "anonymous", who: "a visitor with no session", status: 401 },
] as const)("an attempt by $who", ({ role, status }) => {
  it.each(ACTIONS)("$action is refused, and nothing is recorded", async ({ request }) => {
    const f = await oneBuilding();
    await signInAs(f, role);
    const before = await everyRow();

    const response = await request(f);

    expect(response.status).toBe(status);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("a request that changes nothing", () => {
  it.each<[string, (f: Fixture) => Promise<Response>, number]>([
    ["a status set to what it already is, by PATCH", (f) => patchPost(f.publicPost.id, { status: "reported" }), 200],
    ["a status set to what it already is, by moderate", (f) => moderate(f.publicPost.id, "status", "reported"), 200],
    ["pinning a pinned post, by PATCH", (f) => patchPost(f.pinnedPost.id, { isPinned: true }), 200],
    ["pinning a pinned post, by moderate", (f) => moderate(f.pinnedPost.id, "pin"), 200],
    ["unpinning a post that is not pinned", (f) => moderate(f.publicPost.id, "unpin"), 200],
    ["a section saved as it was", (f) => putSection({ id: f.section.id, name: "Maintenance", description: "Repairs", hasIssueTracking: true, sortOrder: 1 }), 200],
    ["a status that does not exist", (f) => moderate(f.publicPost.id, "status", "ignored"), 400],
    ["an action that does not exist", (f) => moderate(f.publicPost.id, "hide"), 400],
    ["a post that does not exist", () => removePost("no-such-post"), 404],
    ["a comment that does not exist", () => removeComment("no-such-comment"), 404],
    ["a unit that does not exist", () => rotate("no-such-unit"), 404],
    ["an invitation to an address that already has an admin account", () => inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body: { email: "manager@example.test" } })), 409],
  ])("writes no entry: %s", async (_, request, status) => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");

    const response = await request(f);

    expect(response.status).toBe(status);
    expect(await recorded()).toEqual([]);
  });
});

describe("one request that changes two things", () => {
  it("leaves an entry for each: a pin and a status", async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");

    await patchPost(f.publicPost.id, { isPinned: true, status: "acknowledged" });

    expect((await recorded()).map(({ kind }) => kind).sort()).toEqual(["post_pinned", "post_status_changed"]);
  });

  it("leaves an entry for each: a section's name and its settings", async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");

    await putSection({ id: f.section.id, name: "Repairs", description: "Leaks, heat and locks" });

    const entries = await recorded();
    expect(entries.map(({ kind }) => kind).sort()).toEqual(["section_renamed", "section_updated"]);
    // The settings entry names the section as it is now called.
    expect(entries.find(({ kind }) => kind === "section_updated")?.details).toEqual({ section: "Repairs" });
  });
});

describe("a system admin who has entered no building", () => {
  // No post, no comment and no unit is found from outside a building: entering one is what
  // its log records, and each of these would answer with what the building holds.
  it.each<[string, (f: Fixture) => Promise<Response>]>([
    ["pin a post by its id", (f) => moderate(f.publicPost.id, "pin")],
    ["delete a comment by its id", (f) => removeComment(f.comment.id)],
    ["rotate a door code by the unit's id", (f) => rotate(f.unitA.id)],
  ])("cannot %s: nothing is found, changed or recorded", async (_, request) => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin);
    const before = await everyRow();

    const response = await request(f);

    expect(response.status).toBe(404);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("renames a section by its id: the entry belongs to the building of the row", async () => {
    const f = await oneBuilding();
    await oneBuilding("Another House", "another-");
    await signInAsAdmin(f.systemAdmin);

    const response = await putSection({ id: f.section.id, name: "Repairs" });

    expect(response.status).toBe(200);
    expect(await recorded()).toMatchObject([{ kind: "section_renamed", buildingId: f.building.id, actorRole: "system_admin", actorId: f.systemAdmin.id }]);
  });
});

describe("POST /api/admin/system/onboard", () => {
  const onboarding = { address: "3 Third Street", borough: "manhattan", zip: "10027", floors: 2, totalUnits: 4, tenantRepEmail: "rep-three@example.test", tenantRepPassword: "a-test-password" };

  it("records the tenant rep's role in the new building's log", async () => {
    const f = await oneBuilding();
    await signInAs(f, "system_admin");

    const response = await onboard(apiRequest("/api/admin/system/onboard", { body: onboarding }));

    expect(response.status).toBe(200);
    const { buildingId } = await response.json();
    const rep = await prisma.admin.findUniqueOrThrow({ where: { email: "rep-three@example.test" } });
    expect(buildingId).not.toBe(f.building.id);
    expect(await recorded()).toEqual([
      { ...entry({ kind: "role_granted", subjectId: rep.id, details: { role: { code: "tenant_rep" } } }), buildingId, actorRole: "system_admin", actorId: f.systemAdmin.id },
    ]);
  });

  it("records nothing when it is refused", async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    const before = await everyRow();

    const response = await onboard(apiRequest("/api/admin/system/onboard", { body: onboarding }));

    expect(response.status).toBe(401);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("POST /api/admin/system/switch-building", () => {
  const where = async () => (await recorded()).map(({ kind, buildingId, actorRole, actorId }) => ({ kind, buildingId, actorRole, actorId }));

  it("records entering a building and leaving it, in that building's log", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin);
    const by = { actorRole: "system_admin", actorId: f.systemAdmin.id };

    expect((await enter(f.building.id)).status).toBe(200);
    expect(await where()).toEqual([{ kind: "building_entered", buildingId: f.building.id, ...by }]);

    expect((await enter(null)).status).toBe(200);
    expect(await prisma.auditLogEntry.findMany({ where: { kind: "building_left" } })).toMatchObject([{ buildingId: f.building.id, ...by }]);
    expect(await prisma.auditLogEntry.count()).toBe(2);
  });

  it("records leaving one building and entering the next when it goes straight from one to another", async () => {
    const f = await oneBuilding();
    const next = await createBuilding({ name: "Next House" });
    await signInAs(f, "system_admin");

    expect((await enter(next.id)).status).toBe(200);

    expect((await where()).sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { kind: "building_entered", buildingId: next.id, actorRole: "system_admin", actorId: f.systemAdmin.id },
      { kind: "building_left", buildingId: f.building.id, actorRole: "system_admin", actorId: f.systemAdmin.id },
    ]);
    expect(await getSession()).toMatchObject({ buildingId: next.id });
  });

  it.each<[string, (f: Fixture) => Promise<Response>, number]>([
    ["entering the building it is already in", (f) => enter(f.building.id), 200],
    ["a building that does not exist", () => enter("no-such-building"), 404],
  ])("records nothing for %s", async (_, request, status) => {
    const f = await oneBuilding();
    await signInAs(f, "system_admin");

    expect((await request(f)).status).toBe(status);

    expect(await recorded()).toEqual([]);
    expect(await getSession()).toMatchObject({ buildingId: f.building.id });
  });

  it("records nothing for leaving when it is in no building", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin);

    expect((await enter(null)).status).toBe(200);

    expect(await recorded()).toEqual([]);
  });

  it.each(["tenant_rep", "mgmt_rep", "unitA"] as const)("is refused to a %s, and records nothing", async (role) => {
    const f = await oneBuilding();
    const next = await createBuilding();
    await signInAs(f, role);
    const before = await everyRow();

    expect((await enter(next.id)).status).toBe(401);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("PATCH /api/admin/system/signups", () => {
  const signupRequest = () =>
    prisma.buildingSignup.create({ data: { address: "5 Signup Street", contactName: "Avery Applicant", contactEmail: "applicant@example.test" } });

  it("records a change of status in the log that belongs to no building, without the applicant", async () => {
    const f = await oneBuilding();
    const signup = await signupRequest();
    // Wherever the system admin is: a signup request is in no building.
    await signInAs(f, "system_admin");

    expect((await setSignupStatus(signup.id, "approved")).status).toBe(200);

    const entries = await recorded();
    expect(entries).toEqual([
      {
        ...entry({ kind: "signup_status_changed", subjectId: signup.id, details: { from: { code: "pending" }, to: { code: "approved" } } }),
        buildingId: null,
        actorRole: "system_admin",
        actorId: f.systemAdmin.id,
      },
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/Signup Street|Avery|applicant@/);
  });

  it("records nothing when the status stays the same, or the caller is not a system admin", async () => {
    const f = await oneBuilding();
    const signup = await signupRequest();

    await signInAs(f, "system_admin");
    expect((await setSignupStatus(signup.id, "pending")).status).toBe(200);
    await signInAs(f, "tenant_rep");
    expect((await setSignupStatus(signup.id, "approved")).status).toBe(401);

    expect(await recorded()).toEqual([]);
  });
});

// What the log leaves out, on purpose: an admin writing a bulletin (the post is its own
// record, under the admin's role), and an admin's own email settings and password.
describe("what is not an administrative action on the building", () => {
  it("leaves no entry: a bulletin, an admin's own notification settings, an admin's own password", async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");

    const responses = [
      await sendBulletin(apiRequest("/api/admin/bulletin", { body: { title: "Notice", content: "Boiler work on Friday.", sectionId: f.section.id } })),
      await saveNotificationSettings(apiRequest("/api/admin/notification-settings", { method: "PATCH", body: { notifyDigest: true } })),
      await updateSettings(apiRequest("/api/settings", { method: "PATCH", body: { currentPassword: "the-rep-password", newPassword: "another-long-password" } })),
    ];

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(await recorded()).toEqual([]);
  });
});

describe("an action and its entry", () => {
  // The database is made to refuse every new entry, as it would if the table were broken.
  beforeEach(refuseAuditEntries);
  afterEach(acceptAuditEntries);

  it.each(ACTIONS)("happen together or not at all: $action changes nothing when its entry cannot be written", async ({ request }) => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    const before = await everyRow();

    await expect(request(f)).rejects.toThrow();

    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("happen together or not at all: a system admin stays where it was", async () => {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin);

    await expect(enter(f.building.id)).rejects.toThrow();

    expect(await getSession()).toMatchObject({ buildingId: null });
  });
});

describe("audited()", () => {
  const adminSession = async () => {
    const session = await getSession();
    if (session?.type !== "admin") throw new Error("The test is not signed in as an admin");
    return session;
  };

  it("leaves no entry when the action fails after it was recorded", async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    const session = await adminSession();

    await expect(
      audited(session, async (tx, record) => {
        await record({ kind: "post_deleted", postId: f.publicPost.id });
        await tx.post.delete({ where: { id: "no-such-post" } });
      }),
    ).rejects.toThrow();

    expect(await recorded()).toEqual([]);
  });

  it("refuses an entry about a post the admin may not see, or one that is already gone", async () => {
    const f = await oneBuilding();
    const elsewhere = await oneBuilding("Another House", "another-");
    await signInAs(f, "tenant_rep");
    const session = await adminSession();

    await expect(audited(session, (_, record) => record({ kind: "post_pinned", postId: elsewhere.publicPost.id }))).rejects.toThrow(/not there for this admin/);
    await expect(
      audited(session, async (tx, record) => {
        await tx.post.delete({ where: { id: f.publicPost.id } });
        await record({ kind: "post_deleted", postId: f.publicPost.id });
      }),
    ).rejects.toThrow(/before deleting the post/);

    expect(await recorded()).toEqual([]);
    // The deletion was undone with the entry that could not be written.
    expect(await prisma.post.count({ where: { id: f.publicPost.id } })).toBe(1);
  });

  it.each(["tenant_rep", "mgmt_rep"] as const)("refuses an entry by a %s that names another building, or none", async (role) => {
    const f = await oneBuilding();
    const elsewhere = await createBuilding();
    await signInAs(f, role);
    const session = await adminSession();

    for (const buildingId of [elsewhere.id, null]) {
      await expect(audited(session, (_, record) => record({ kind: "section_created", buildingId }))).rejects.toThrow(/other than this admin's own/);
    }
    expect(await recorded()).toEqual([]);
  });

  it("takes the actor from the session: a unit's session records nothing", async () => {
    const f = await oneBuilding();
    await signInAs(f, "unitA");
    const session = (await getSession()) as never;

    await expect(audited(session, (_, record) => record({ kind: "section_created", buildingId: f.building.id }))).rejects.toThrow(/Only an admin/);
    expect(await recorded()).toEqual([]);
  });
});

describe("the table", () => {
  const anEntry = async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    await moderate(f.publicPost.id, "pin");
    return prisma.auditLogEntry.findFirstOrThrow();
  };

  it("refuses to change an entry", async () => {
    const { id } = await anEntry();

    await expect(prisma.auditLogEntry.update({ where: { id }, data: { kind: "post_unpinned" } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLogEntry.updateMany({ data: { actorRole: "mgmt_rep" } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "audit_log" SET "created_at" = now() - interval '1 year'`)).rejects.toThrow(/append-only/);

    expect(await prisma.auditLogEntry.findMany()).toMatchObject([{ id, kind: "post_pinned", actorRole: "tenant_rep" }]);
  });

  it("refuses to remove an entry", async () => {
    const { id } = await anEntry();

    await expect(prisma.auditLogEntry.delete({ where: { id } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLogEntry.deleteMany()).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "audit_log"`)).rejects.toThrow(/append-only/);

    expect(await prisma.auditLogEntry.count()).toBe(1);
  });

  it("keeps an entry when the post, the unit's account, the admin and the building it names are gone", async () => {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    await moderate(f.publicPost.id, "status", "fixed");
    await removePost(f.publicPost.id);
    await rotate(f.unitA.id);
    const before = await recorded();
    expect(before).toHaveLength(3);

    await prisma.building.delete({ where: { id: f.building.id } });
    await prisma.admin.delete({ where: { id: f.tenantRep.id } });

    expect(await prisma.post.count()).toBe(0);
    expect(await prisma.unit.count()).toBe(0);
    expect(await recorded()).toEqual(before);
  });
});

describe("the code", () => {
  const sourceFiles = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((item) => {
      const path = join(folder, item.name);
      if (item.isDirectory()) return item.name === "generated" ? [] : sourceFiles(path);
      return /\.(ts|tsx|mts|mjs|js)$/.test(item.name) ? [path] : [];
    });

  const code = [...sourceFiles("src"), ...sourceFiles("scripts"), "prisma/seed.ts"].map((path) => ({ path, text: readFileSync(path, "utf8") }));

  it("writes to the audit log in one place, and only to add an entry", () => {
    const writes = code.flatMap(({ path, text }) =>
      [...text.matchAll(/auditLogEntry\s*\.\s*(create\w*|update\w*|upsert|delete\w*)/g)].map((match) => `${path}: ${match[1]}`),
    );

    expect(writes).toEqual(["src/lib/audit-log.ts: create"]);
  });

  it("never reaches the table with SQL of its own", () => {
    // The table's name in the database. Code that names it is going around the Prisma model.
    expect(code.filter(({ text }) => /\baudit_log\b/.test(text)).map(({ path }) => path)).toEqual([]);
  });

  it("has the wording of every detail line next to the wording of its kind", () => {
    const keys = Object.keys(appStrings);
    const kinds = keys.filter((key) => key.startsWith("audit_kind_")).map((key) => key.slice("audit_kind_".length));

    expect(kinds.length).toBeGreaterThan(0);
    expect(keys.filter((key) => key.startsWith("audit_detail_")).filter((key) => !kinds.includes(key.slice("audit_detail_".length)))).toEqual([]);
  });
});

// ─── Reading ─────────────────────────────────────────────

/** The log as the signed-in viewer is given it. */
async function logFor(f: Fixture, role: Parameters<typeof signInAs>[1], page = 1) {
  await signInAs(f, role);
  const session = await getSession();
  if (!session) throw new Error("The test is not signed in");
  return readAuditLog(session, page);
}

const logPage = (page?: string) => AuditLogPage({ searchParams: Promise.resolve(page ? { page } : {}) });

const READERS = [
  { role: "unitA", who: "a unit" },
  { role: "unitB", who: "another unit" },
  { role: "tenant_rep", who: "the tenant rep" },
  { role: "system_admin", who: "a system admin who has entered the building" },
] as const;

describe("who may read the log", () => {
  async function buildingWithEntries() {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    await moderate(f.publicPost.id, "pin");
    await putSection({ id: f.section.id, name: "Repairs" });
    return f;
  }

  it.each(READERS)("$who reads the entries of its building", async ({ role }) => {
    const f = await buildingWithEntries();

    const log = await logFor(f, role);

    expect(log?.lines.map(({ kind }) => kind).sort()).toEqual(["post_pinned", "section_renamed"]);
    expect(pageText(await logPage())).toContain("Renamed a section");
  });

  it("a management rep reads none of it", async () => {
    const f = await buildingWithEntries();

    expect(await logFor(f, "mgmt_rep")).toBeNull();
    await expect(logPage()).rejects.toMatchObject(NOT_FOUND);
    expect(canReadAuditLog({ ...adminViewer("mgmt_rep", f.building.id), role: "mgmt_rep", adminId: "", email: "", name: null })).toBe(false);
  });

  it("a role the log does not know reads none of it", () => {
    expect(canReadAuditLog({ type: "admin", role: "board_member", buildingId: "any", adminId: "", email: "", name: null } as never)).toBe(false);
  });

  it("a visitor with no session is sent away", async () => {
    await buildingWithEntries();
    signOut();

    await expect(logPage()).rejects.toMatchObject(redirectTo("/"));
  });

  it("a unit whose door code was scanned and that has not registered is sent to register", async () => {
    const f = await buildingWithEntries();
    await signInAsUnit(await createUnit(f.building.id, { isRegistered: false }));

    await expect(logPage()).rejects.toMatchObject(redirectTo("/register"));
  });

  it.each(["unitA", "tenant_rep", "mgmt_rep", "system_admin"] as const)("a %s of another building reads none of this one's", async (role) => {
    const f = await buildingWithEntries();
    const elsewhere = await oneBuilding("Another House", "another-");

    const log = await logFor(elsewhere, role);

    expect(log?.lines ?? []).toEqual([]);
    if (role !== "mgmt_rep") expect(pageText(await logPage())).not.toMatch(/Repairs|Renamed|Pinned a post/);
    // The entries are there: the building's own tenant rep reads them.
    expect((await logFor(f, "tenant_rep"))?.lines).toHaveLength(2);
  });

  it("a system admin who has entered no building reads the entries that belong to none, and no building's", async () => {
    const f = await buildingWithEntries();
    const signup = await prisma.buildingSignup.create({ data: { address: "5 Signup Street", contactName: "Avery Applicant", contactEmail: "applicant@example.test" } });
    await signInAsAdmin(f.systemAdmin);
    await setSignupStatus(signup.id, "approved");

    const outside = await readAuditLog((await getSession())!);
    expect(outside?.lines.map(({ kind }) => kind)).toEqual(["signup_status_changed"]);
    const text = pageText(await logPage());
    expect(text).toContain("Changed the status of a building signup request");
    expect(text).toContain("From Pending to Approved");
    expect(text).not.toMatch(/Renamed|Pinned a post|Signup Street|Avery|applicant@/);

    // Inside the building it is the other way round.
    const inside = await logFor(f, "system_admin");
    expect(inside?.lines.map(({ kind }) => kind)).not.toContain("signup_status_changed");
    // Nobody else is shown what belongs to no building.
    for (const role of ["unitA", "tenant_rep"] as const) {
      expect((await logFor(f, role))?.lines.map(({ kind }) => kind)).not.toContain("signup_status_changed");
    }
  });
});

describe("what an entry about a post tells its reader", () => {
  /** Everything the tenant rep can do to a post, done to the public one and to the private one. */
  async function moderatedBuilding() {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    for (const post of [f.publicPost, f.privatePost]) {
      await moderate(post.id, "pin");
      await moderate(post.id, "status", "fixed");
    }
    await removeComment(f.comment.id);
    await removeComment(f.repComment.id);
    return f;
  }

  const KINDS = ["comment_deleted", "post_pinned", "post_status_changed"];

  /** For each kind: how many entries the reader is given, how many with the post, how many with details. */
  const told = (log: Awaited<ReturnType<typeof readAuditLog>>) =>
    Object.fromEntries(
      KINDS.map((kind) => {
        const lines = log!.lines.filter((line) => line.kind === kind);
        return [kind, { lines: lines.length, withPost: lines.filter((line) => line.post).length, withDetails: lines.filter((line) => line.details).length }];
      }),
    );

  it.each(["unitA", "tenant_rep", "system_admin"] as const)("%s, who may open both posts, is given the title and the details of both", async (role) => {
    const f = await moderatedBuilding();

    const log = await logFor(f, role);

    for (const kind of KINDS) {
      expect(told(log)[kind]).toMatchObject({ lines: 2, withPost: 2, withDetails: 2 });
    }
    const text = pageText(await logPage());
    expect(text).toContain(PUBLIC_TITLE);
    expect(text).toContain(PRIVATE_TITLE);
  });

  it("another unit is given the public post's, and of the private post's only that something happened", async () => {
    const f = await moderatedBuilding();

    const log = await logFor(f, "unitB");

    for (const kind of KINDS) {
      expect(told(log)[kind]).toMatchObject({ lines: 2, withPost: 1, withDetails: 1 });
    }
    // The three entries about the private post: when, which role, what kind. Nothing else.
    const hidden = log!.lines.filter((line) => !line.details);
    expect(hidden).toHaveLength(3);
    for (const line of hidden) {
      expect(Object.keys(line).sort()).toEqual(["actorRole", "at", "details", "id", "kind", "post"]);
      expect(line).toMatchObject({ actorRole: "tenant_rep", details: null, post: null });
    }
    expect(JSON.stringify(log)).not.toContain(f.privatePost.id);
    expect(JSON.stringify(log)).not.toContain(PRIVATE_TITLE);

    const text = pageText(await logPage());
    expect(text).toContain(PUBLIC_TITLE);
    expect(text).not.toContain(PRIVATE_TITLE);
    expect(text).not.toContain(f.privatePost.id);
    expect(text).toContain("Details are private");
  });

  it("shows the title as a link to the post, to those who may open it", async () => {
    const f = await moderatedBuilding();
    await signInAs(f, "unitB");

    const links = pageText(await logPage()).match(/\/post\/[\w-]+/g) ?? [];

    expect(new Set(links)).toEqual(new Set([`/post/${f.publicPost.id}`]));
  });

  describe("once the post is deleted", () => {
    async function afterDeletion(post: "publicPost" | "privatePost") {
      const f = await moderatedBuilding();
      await signInAs(f, "tenant_rep");
      await removePost(f[post].id);
      return f;
    }

    it("nobody is given a title: there is none left to read", async () => {
      const f = await afterDeletion("publicPost");

      for (const { role } of READERS) {
        const log = await logFor(f, role);
        expect(JSON.stringify(log)).not.toContain(PUBLIC_TITLE);
        expect(pageText(await logPage())).not.toContain(PUBLIC_TITLE);
      }
      expect(JSON.stringify(await everyRow().then((rows) => [...rows.entries()].filter(([key]) => key.startsWith("audit_log/"))))).not.toContain(PUBLIC_TITLE);
    });

    it.each(READERS)("the deletion of a public post is shown to $who with the unit that wrote it", async ({ role }) => {
      const f = await afterDeletion("publicPost");

      const log = await logFor(f, role);

      expect(log!.lines.find((line) => line.kind === "post_deleted")).toMatchObject({ post: null, details: { author: UNIT_1A } });
      expect(pageText(await logPage())).toContain("Post by Unit 1A");
    });

    it.each(["unitA", "tenant_rep", "system_admin"] as const)("the deletion of a private post is shown to %s with the unit that wrote it", async (role) => {
      const f = await afterDeletion("privatePost");

      const log = await logFor(f, role);

      expect(log!.lines.find((line) => line.kind === "post_deleted")).toMatchObject({ post: null, details: { author: UNIT_1A } });
    });

    it("the deletion of a private post tells another unit only that a post was deleted", async () => {
      const f = await afterDeletion("privatePost");

      const log = await logFor(f, "unitB");

      // Every entry about the private post, the earlier ones included.
      const aboutPrivatePost = log!.lines.filter((line) => !line.details);
      expect(aboutPrivatePost.map(({ kind }) => kind).sort()).toEqual(["comment_deleted", "post_deleted", "post_pinned", "post_status_changed"]);
      expect(log!.lines.find((line) => line.kind === "post_deleted")).toMatchObject({ post: null, details: null });
      expect(pageText(await logPage())).toContain("Deleted a post");
    });
  });

  it("shows no title for an entry that names a post of another building", async () => {
    const f = await oneBuilding();
    const elsewhere = await oneBuilding("Another House", "another-");
    // No route writes such a row. If one ever did, the title would still go through the rule.
    await prisma.auditLogEntry.create({
      data: { buildingId: f.building.id, kind: "post_pinned", actorRole: "tenant_rep", actorId: f.tenantRep.id, postId: elsewhere.privatePost.id, restricted: true },
    });

    for (const role of ["unitA", "tenant_rep"] as const) {
      const log = await logFor(f, role);
      expect(log!.lines).toMatchObject([{ kind: "post_pinned", post: null }]);
      expect(pageText(await logPage())).not.toContain(PRIVATE_TITLE);
    }
  });

  it("holds no title and no body, whatever was done", async () => {
    const f = await moderatedBuilding();
    await signInAs(f, "tenant_rep");
    await removePost(f.publicPost.id);
    await removePost(f.privatePost.id);

    const table = JSON.stringify(await prisma.auditLogEntry.findMany());

    expect(table).not.toContain(PUBLIC_TITLE);
    expect(table).not.toContain(PRIVATE_TITLE);
    expect(table).not.toMatch(/Body of post|Mine too|Noted/);
  });
});

describe("what an entry about a unit tells its reader", () => {
  async function afterRotation() {
    const f = await oneBuilding();
    await signInAs(f, "tenant_rep");
    await rotate(f.unitB.id);
    return f;
  }

  it.each(["tenant_rep", "system_admin"] as const)("a %s is told which unit's door code was rotated", async (role) => {
    const f = await afterRotation();

    const log = await logFor(f, role);

    expect(log!.lines).toMatchObject([{ kind: "unit_qr_rotated", details: { unit: UNIT_2B } }]);
    expect(pageText(await logPage())).toContain("Unit 2B");
  });

  it("another unit is told that a door code was rotated, and not whose", async () => {
    const f = await afterRotation();

    const log = await logFor(f, "unitA");

    expect(log!.lines).toMatchObject([{ kind: "unit_qr_rotated", details: null }]);
    expect(JSON.stringify(log)).not.toContain(f.unitB.id);
    const text = pageText(await logPage());
    expect(text).toContain("Rotated a unit's door code");
    expect(text).not.toContain("2B");
  });

  it("the unit itself is told, once its next tenant has registered", async () => {
    const f = await afterRotation();
    await prisma.unit.update({ where: { id: f.unitB.id }, data: { isRegistered: true } });

    const log = await logFor(f, "unitB");

    expect(log!.lines).toMatchObject([{ kind: "unit_qr_rotated", details: { unit: UNIT_2B } }]);
  });
});

describe("the page", () => {
  /** One of every kind of entry a building's log can hold. */
  async function busyBuilding() {
    const f = await oneBuilding();
    await signInAsAdmin(f.systemAdmin);
    await enter(f.building.id);
    await inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body: { email: "new-manager@example.test", name: "Nat Newcomer" } }));
    await enter(null);
    await signInAs(f, "tenant_rep");
    // Posts are deleted last, so that everything else still has its post to act on.
    const deletesPost = ({ action }: Action) => Number(/DELETE \/api\/admin\/posts|\(delete\)/.test(action));
    for (const { request } of [...ACTIONS].sort((a, b) => deletesPost(a) - deletesPost(b))) {
      await request(f);
    }
    // 1A's door code was rotated on the way: its next tenant registers, and reads the log.
    await prisma.unit.update({ where: { id: f.unitA.id }, data: { isRegistered: true } });
    return f;
  }

  it.each(READERS)("shows $who the role of whoever acted, and never an email, a name or an account id", async ({ role }) => {
    const f = await busyBuilding();
    const log = await logFor(f, role);

    const text = pageText(await logPage());
    const given = JSON.stringify(log);

    expect(log!.lines.length).toBeGreaterThan(10);
    expect(text).toContain("Tenant rep");
    expect(text).toContain("System admin");
    for (const secret of [...PEOPLE, "new-manager@example.test", "Nat Newcomer", f.tenantRep.id, f.systemAdmin.id, f.mgmtRep.id]) {
      expect(text).not.toContain(secret);
      expect(given).not.toContain(secret);
    }
    expect(given).not.toMatch(/actorId|subjectId/);
  });

  it("words every kind of entry, and every detail line it shows", async () => {
    const f = await busyBuilding();
    const log = await logFor(f, "tenant_rep");

    const kinds = new Set(log!.lines.map(({ kind }) => kind));
    expect([...kinds].sort()).toEqual([
      "building_entered",
      "building_left",
      "comment_deleted",
      "post_deleted",
      "post_pinned",
      "post_status_changed",
      "post_unpinned",
      "role_granted",
      "section_created",
      "section_renamed",
      "section_updated",
      "unit_qr_rotated",
    ]);
    for (const line of log!.lines) {
      const { actor, action, detail } = auditWording(line, appStrings);
      expect(action).toBe((appStrings as Record<string, string>)[`audit_kind_${line.kind}`]);
      expect(actor).toMatch(/^(Tenant rep|System admin)$/);
      // No code, and no {name} left unfilled.
      if (detail !== null) expect(detail).not.toMatch(/[{}]|_/);
      if (`audit_detail_${line.kind}` in appStrings) expect(detail).not.toBeNull();
    }
    const text = pageText(await logPage());
    expect(text).toContain("Role: Management rep");
    expect(text).toContain("From “Maintenance” to “Repairs”");
    expect(text).toContain("Post by Unit 1A: from Reported to Fixed");
    expect(text).toContain("Comment by Unit 2B, on a post by Unit 1A");
  });

  it("words a kind it has no string for, and a role it does not know, without failing", () => {
    const line = { id: "x", at: new Date(), kind: "from_a_later_version", actorRole: "board_member", details: { anything: "at all" }, post: null };

    expect(auditWording(line, appStrings)).toEqual({ actor: "board_member", action: "Did something this page cannot describe", detail: null });
  });

  it("leaves a detail line out when one of its values is missing", () => {
    const line = { id: "x", at: new Date(), kind: "section_renamed", actorRole: "tenant_rep", details: { from: "Maintenance" }, post: null };

    expect(auditWording(line, appStrings).detail).toBeNull();
  });

  it("words a line in the reader's language, and falls back to English for a detail line whose translation lost a {name}", () => {
    const line = { id: "x", at: new Date(), kind: "post_status_changed", actorRole: "tenant_rep", details: { author: { unit: "1A" }, from: { code: "reported" }, to: { code: "fixed" } }, post: null };
    const spanish = {
      ...appStrings,
      common_unit: "Unidad",
      audit_value_tenant_rep: "Representante de inquilinos",
      audit_value_reported: "Reportado",
      audit_value_fixed: "Arreglado",
      audit_kind_post_status_changed: "Cambió el estado de una publicación",
      audit_detail_post_status_changed: "Publicación de {author}: de {from} a {to}",
    };

    expect(auditWording(line, spanish)).toEqual({
      actor: "Representante de inquilinos",
      action: "Cambió el estado de una publicación",
      detail: "Publicación de Unidad 1A: de Reportado a Arreglado",
    });
    // The translator renamed a placeholder: the values are still Spanish, the line English.
    expect(auditWording(line, { ...spanish, audit_detail_post_status_changed: "Publicación de {autor}: de {from} a {to}" }).detail).toBe(
      "Post by Unidad 1A: from Reportado to Arreglado",
    );
  });

  it("shows the newest entries first, fifty to a page", async () => {
    const f = await oneBuilding();
    const start = Date.parse("2026-12-01T15:00:00Z");
    await prisma.auditLogEntry.createMany({
      data: Array.from({ length: AUDIT_PAGE_SIZE + 5 }, (_, n) => ({
        buildingId: f.building.id,
        kind: "section_created",
        actorRole: "tenant_rep",
        actorId: f.tenantRep.id,
        details: { section: `Section number ${n + 1}.` },
        createdAt: new Date(start + n * 60_000),
      })),
    });

    const first = await logFor(f, "unitA");
    const second = await logFor(f, "unitA", 2);

    expect(first).toMatchObject({ hasMore: true });
    expect(first!.lines).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first!.lines[0].details).toEqual({ section: `Section number ${AUDIT_PAGE_SIZE + 5}.` });
    expect(second).toMatchObject({ hasMore: false });
    expect(second!.lines.map((line) => line.details)).toEqual([5, 4, 3, 2, 1].map((n) => ({ section: `Section number ${n}.` })));

    const pageOne = pageText(await logPage());
    const pageTwo = pageText(await logPage("2"));
    expect(pageOne).toContain("/audit-log?page=2");
    expect(pageOne).not.toContain("Section number 5.");
    expect(pageTwo).toContain("Section number 5.");
    // Back to the first page, and no further page to go to.
    expect(pageTwo).toMatch(/\/audit-log(?!\?)/);
    expect(pageTwo).not.toContain("/audit-log?page=");
    // Anything that is not a page number is the first page.
    for (const page of ["0", "-1", "abc", "1.5", "9".repeat(30)]) {
      expect(pageText(await logPage(page))).toContain(`Section number ${AUDIT_PAGE_SIZE + 5}.`);
    }
  });

  it("shows each time as New York reads it, in summer and in winter", () => {
    const words = (at: string) => newYorkTime(new Date(at), "en").replace(/\s/g, " ");

    // 03:30 UTC on 1 July is still the evening of 30 June in New York.
    expect(words("2026-07-01T03:30:00Z")).toBe("Jun 30, 2026, 11:30 PM EDT");
    expect(words("2026-12-19T17:05:00Z")).toBe("Dec 19, 2026, 12:05 PM EST");
  });

  it("puts the New York time of each entry on the page", async () => {
    const f = await oneBuilding();
    await prisma.auditLogEntry.create({
      data: { buildingId: f.building.id, kind: "building_entered", actorRole: "system_admin", actorId: f.systemAdmin.id, createdAt: new Date("2026-07-01T03:30:00Z") },
    });
    await signInAs(f, "unitA");

    expect(pageText(await logPage()).replace(/\s/g, " ")).toContain("Jun 30, 2026, 11:30 PM EDT");
  });
});
