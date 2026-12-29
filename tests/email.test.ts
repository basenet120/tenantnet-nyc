import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptEmail, linksIn, REFUSED, sentEmails } from "./helpers/outbox";

// No email leaves the machine: the Resend client is replaced by `send` and `sendBatch`.
const { send, sendBatch } = vi.hoisted(() => ({ send: vi.fn(), sendBatch: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send: sendBatch };
  },
}));

beforeEach(() => {
  acceptEmail(send, sendBatch);
});

type Email = typeof import("@/lib/email");

/** @/lib/email reads RESEND_API_KEY when it is first loaded, so it is loaded again with a key. */
async function emailWithKey(key = "test-key"): Promise<Email> {
  vi.stubEnv("RESEND_API_KEY", key);
  vi.resetModules();
  return import("@/lib/email");
}

/** The one email handed to Resend. */
function sent() {
  const emails = sentEmails(send, sendBatch);
  expect(emails).toHaveLength(1);
  return emails[0];
}

// A value that is harmless as text and is markup if it is pasted into HTML as it is.
const hostile = (field: string) => `<b title="${field}">O'Brien & Sons</b>`;
const escaped = (field: string) => `&lt;b title=&quot;${field}&quot;&gt;O&#39;Brien &amp; Sons&lt;/b&gt;`;
const HOSTILE_URL = 'https://tenantnet.test/post/1"><b title="postUrl">';

// Every template, called with a hostile value in each argument that reaches the HTML.
type Sender = { [Name in keyof Email]: Name extends `send${string}` ? Name : never }[keyof Email];
const TEMPLATES: [name: Sender, call: (email: Email) => Promise<number>, fields: string[]][] = [
  ["sendWelcomeEmail", (email) => email.sendWelcomeEmail("to@example.test", hostile("firstName"), hostile("unitLabel")), ["firstName", "unitLabel"]],
  [
    "sendNewPostNotification",
    (email) => email.sendNewPostNotification(["to@example.test"], hostile("authorLabel"), hostile("postTitle"), hostile("sectionName"), HOSTILE_URL),
    ["authorLabel", "postTitle", "sectionName"],
  ],
  [
    "sendBulletinNotification",
    (email) => email.sendBulletinNotification(["to@example.test"], hostile("authorLabel"), hostile("postTitle"), hostile("sectionName"), HOSTILE_URL),
    ["authorLabel", "postTitle", "sectionName"],
  ],
  [
    "sendCommentNotification",
    (email) => email.sendCommentNotification("to@example.test", hostile("commenterLabel"), hostile("postTitle"), HOSTILE_URL),
    ["commenterLabel", "postTitle"],
  ],
  [
    "sendStatusChangeNotification",
    (email) => email.sendStatusChangeNotification("to@example.test", hostile("postTitle"), hostile("oldStatus"), hostile("newStatus"), HOSTILE_URL),
    ["postTitle", "oldStatus", "newStatus"],
  ],
  ["sendMgmtRepInvite", (email) => email.sendMgmtRepInvite("to@example.test", hostile("buildingName"), hostile("tempPassword")), ["buildingName", "tempPassword"]],
  ["sendTenantRepInvite", (email) => email.sendTenantRepInvite(hostile("to"), hostile("buildingName"), hostile("tempPassword")), ["to", "buildingName", "tempPassword"]],
  // The name of a role is text a system admin typed.
  ["sendAdminInvite", (email) => email.sendAdminInvite("to@example.test", hostile("buildingName"), hostile("roleName"), hostile("tempPassword")), ["buildingName", "roleName", "tempPassword"]],
  ["sendRoleAddedEmail", (email) => email.sendRoleAddedEmail("to@example.test", hostile("buildingName"), hostile("roleName")), ["buildingName", "roleName"]],
  ["sendBuildingSignupConfirmation", (email) => email.sendBuildingSignupConfirmation("to@example.test"), []],
  // It takes the address and nothing else: there is nothing it could say about a message.
  ["sendMessageNotice", (email) => email.sendMessageNotice("to@example.test"), []],
  ["sendPostForwardEmail", (email) => email.sendPostForwardEmail(["to@example.test"], hostile("postTitle"), hostile("sectionName"), HOSTILE_URL), ["postTitle", "sectionName"]],
  [
    "sendWeeklyDigest",
    (email) =>
      email.sendWeeklyDigest(
        "to@example.test",
        [{ title: hostile("title"), sectionName: hostile("sectionName"), createdAt: new Date(), url: HOSTILE_URL }],
        hostile("buildingName"),
      ),
    ["title", "sectionName", "buildingName"],
  ],
];

describe("email templates", () => {
  it("are all covered here", async () => {
    const email = await emailWithKey();
    const senders = Object.keys(email).filter((name) => name.startsWith("send"));

    expect(TEMPLATES.map(([name]) => name).sort()).toEqual(senders.sort());
  });

  it.each(TEMPLATES)("%s escapes every value it puts into the HTML", async (_, call, fields) => {
    await call(await emailWithKey());

    const { html } = sent();
    for (const field of fields) expect(html).toContain(escaped(field));
    // Nothing hostile survives as markup, the link target included.
    expect(html).not.toContain("<b title=");
    expect(html).not.toContain("O'Brien & Sons");
  });

  it("keep a subject as the plain text it is", async () => {
    const email = await emailWithKey();

    await email.sendWelcomeEmail("to@example.test", "O'Brien & Sons", "3B");

    expect(sent().subject).toBe("Welcome to TENANTNET.NYC, O'Brien & Sons!");
  });

  it("send a signup confirmation that repeats nothing the requester typed", async () => {
    const email = await emailWithKey();

    // The form is open to anyone and the recipient is unverified: the function takes no text to repeat.
    expect(email.sendBuildingSignupConfirmation).toHaveLength(1);
    await email.sendBuildingSignupConfirmation("to@example.test");

    expect(sent().subject).toBe("TENANTNET.NYC — We received your request");
  });

  it("leave ordinary values as they are", async () => {
    const email = await emailWithKey();

    await email.sendPostForwardEmail(["to@example.test"], "Hallway light is out", "Maintenance", "https://tenantnet.test/post/1");

    expect(sent().html).toContain("Hallway light is out");
    expect(sent().html).toContain("Maintenance");
  });

  it.each(TEMPLATES)("%s links only to the site this is served from", async (_, call) => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test/");
    await call(await emailWithKey());

    const { html } = sent();
    // The links a template builds itself. The one it is handed is the caller's to get right.
    const ownLinks = linksIn(html).filter((link) => !link.startsWith("https://tenantnet.test/post/1"));
    for (const link of ownLinks) expect(link).toMatch(/^https:\/\/tenants\.example\.test\/[a-z]/);
    expect(html).not.toContain("https://tenantnet.nyc");
  });

  it("link a welcome to the dashboard, an invite to the admin sign-in, and each digest row to its post", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test");
    const email = await emailWithKey();

    await email.sendWelcomeEmail("to@example.test", "Ada", "3B");
    await email.sendMgmtRepInvite("to@example.test", "Test Building", "temp-password");
    await email.sendTenantRepInvite("to@example.test", "Test Building", "temp-password");
    await email.sendWeeklyDigest(
      "to@example.test",
      [{ title: "Hallway light is out", sectionName: "Maintenance", createdAt: new Date(), url: "https://tenants.example.test/post/abc" }],
      "Test Building",
    );

    const [welcome, mgmtInvite, repInvite, digest] = sentEmails(send, sendBatch).map((sentEmail) => linksIn(sentEmail.html));
    expect(welcome).toEqual(["https://tenants.example.test/dashboard"]);
    expect(mgmtInvite).toEqual(["https://tenants.example.test/admin/login"]);
    expect(repInvite).toEqual(["https://tenants.example.test/admin/login"]);
    expect(digest).toContain("https://tenants.example.test/post/abc");
  });

  it("tell the reader of a notification where to turn it off", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test");
    const email = await emailWithKey();
    const url = "https://tenants.example.test/post/abc";

    await email.sendNewPostNotification(["to@example.test"], "Unit 3B", "Leak", "Maintenance", url);
    await email.sendBulletinNotification(["to@example.test"], "Tenant Rep", "Boiler", "Bulletins", url);
    await email.sendCommentNotification("to@example.test", "Unit 4C", "Leak", url);
    await email.sendStatusChangeNotification("to@example.test", "Leak", "reported", "fixed", url);
    await email.sendPostForwardEmail(["to@example.test"], "Leak", "Maintenance", url);
    await email.sendWeeklyDigest("to@example.test", [], "Test Building");

    const links = sentEmails(send, sendBatch).map((sentEmail) => linksIn(sentEmail.html));
    for (const tenantEmail of links.slice(0, 4)) expect(tenantEmail).toContain("https://tenants.example.test/settings");
    for (const adminEmail of links.slice(4)) expect(adminEmail).toContain("https://tenants.example.test/admin/notifications");
  });

  it("show a status change from no status as the new status alone", async () => {
    const email = await emailWithKey();

    await email.sendStatusChangeNotification("to@example.test", "Leak", null, "acknowledged", "https://tenantnet.test/post/1");

    expect(sent().html).toContain("acknowledged");
    expect(sent().html).not.toContain("&rarr;");
    expect(sent().html).not.toContain("null");
  });

  it("tell an invited management rep that they see the posts open to management, not all of them", async () => {
    const email = await emailWithKey();

    await email.sendMgmtRepInvite("to@example.test", "Test Building", "temp-password");

    expect(sent().html).toContain("the posts that are open to management");
    expect(sent().html).not.toContain("all posts");
    // Nothing in an invitation says that a building has sections management cannot see.
    expect(sent().html).not.toMatch(/tenant-only|hidden/i);
  });
});

describe("delivery", () => {
  const post = ["Unit 3B", "Leak", "Maintenance", "https://tenantnet.test/post/1"] as const;

  it("gives several recipients an email each, in one call, so none sees another's address", async () => {
    const email = await emailWithKey();

    const accepted = await email.sendNewPostNotification(["a@example.test", "b@example.test", "c@example.test"], ...post);

    expect(accepted).toBe(3);
    expect(send).not.toHaveBeenCalled();
    expect(sendBatch).toHaveBeenCalledTimes(1);
    expect(sentEmails(send, sendBatch).map(({ from, to }) => ({ from, to }))).toEqual(
      ["a@example.test", "b@example.test", "c@example.test"].map((to) => ({ from: email.FROM_ADDRESS, to })),
    );
  });

  it("sends more than 100 emails in calls of 100, the most Resend takes at once", async () => {
    const email = await emailWithKey();
    const everyone = Array.from({ length: 250 }, (_, n) => `unit-${n}@example.test`);

    const accepted = await email.sendBulletinNotification(everyone, "Tenant Rep", "Boiler", "Bulletins", "https://tenantnet.test/post/1");

    expect(accepted).toBe(250);
    expect(sendBatch.mock.calls.map(([batch]) => batch.length)).toEqual([100, 100, 50]);
    expect(sentEmails(send, sendBatch).map(({ to }) => to)).toEqual(everyone);
  });

  it("calls nobody when there is nobody to send to", async () => {
    const email = await emailWithKey();

    expect(await email.sendNewPostNotification([], ...post)).toBe(0);
    expect(await email.sendPostForwardEmail([], "Leak", "Maintenance", "https://tenantnet.test/post/1")).toBe(0);

    expect(sentEmails(send, sendBatch)).toEqual([]);
  });

  it("reports an email Resend accepted", async () => {
    const email = await emailWithKey();

    expect(await email.sendCommentNotification("to@example.test", "Unit 4C", "Leak", "https://tenantnet.test/post/1")).toBe(1);
  });

  it("reports nothing sent when Resend returns an error, which it does instead of throwing", async () => {
    const email = await emailWithKey();
    send.mockResolvedValue(REFUSED);
    sendBatch.mockResolvedValue(REFUSED);

    expect(await email.sendCommentNotification("to@example.test", "Unit 4C", "Leak", "https://tenantnet.test/post/1")).toBe(0);
    expect(await email.sendNewPostNotification(["a@example.test", "b@example.test"], ...post)).toBe(0);
  });

  it("reports nothing sent, and does not throw, when Resend cannot be reached", async () => {
    const email = await emailWithKey();
    send.mockRejectedValue(new Error("network down"));

    expect(await email.sendWelcomeEmail("to@example.test", "Ada", "3B")).toBe(0);
  });

  it("sends nothing without RESEND_API_KEY", async () => {
    const email = await emailWithKey("");

    expect(email.resend).toBeNull();
    expect(await email.sendWelcomeEmail("to@example.test", "Ada", "3B")).toBe(0);
    expect(await email.sendNewPostNotification(["a@example.test", "b@example.test"], ...post)).toBe(0);
    expect(sentEmails(send, sendBatch)).toEqual([]);
  });

  it("logs who would have been written to on a developer's machine only", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    // A deployment without the key must not put people's addresses in its logs.
    vi.stubEnv("NODE_ENV", "production");
    await (await emailWithKey("")).sendWelcomeEmail("tenant@example.test", "Ada", "3B");
    expect(info).not.toHaveBeenCalled();

    vi.stubEnv("NODE_ENV", "development");
    await (await emailWithKey("")).sendWelcomeEmail("tenant@example.test", "Ada", "3B");
    expect(info).toHaveBeenCalledWith(expect.stringContaining("tenant@example.test"));
  });
});

describe("escapeHtml", () => {
  it("escapes the five characters that can open markup or close an attribute", async () => {
    const { escapeHtml } = await import("@/lib/email");

    expect(escapeHtml(`<a href="x" title='y'>Tom & Jerry</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;Tom &amp; Jerry&lt;/a&gt;",
    );
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
    expect(escapeHtml("Unit 3B")).toBe("Unit 3B");
  });
});
