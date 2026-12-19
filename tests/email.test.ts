import { describe, expect, it, vi } from "vitest";

// No email leaves the machine: the Resend client is replaced by `send`.
const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Email = typeof import("@/lib/email");

/** @/lib/email reads RESEND_API_KEY when it is first loaded, so it is loaded again with a key. */
async function emailWithKey(): Promise<Email> {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.resetModules();
  return import("@/lib/email");
}

/** The one email handed to Resend. */
function sent(): { to: string | string[]; subject: string; html: string } {
  expect(send).toHaveBeenCalledTimes(1);
  return send.mock.calls[0][0];
}

// A value that is harmless as text and is markup if it is pasted into HTML as it is.
const hostile = (field: string) => `<b title="${field}">O'Brien & Sons</b>`;
const escaped = (field: string) => `&lt;b title=&quot;${field}&quot;&gt;O&#39;Brien &amp; Sons&lt;/b&gt;`;
const HOSTILE_URL = 'https://tenantnet.test/post/1"><b title="postUrl">';

// Every template, called with a hostile value in each argument that reaches the HTML.
const TEMPLATES: [name: keyof Email, call: (email: Email) => Promise<void>, fields: string[]][] = [
  ["sendWelcomeEmail", (email) => email.sendWelcomeEmail("to@example.test", hostile("firstName"), hostile("unitLabel")), ["firstName", "unitLabel"]],
  [
    "sendNewPostNotification",
    (email) => email.sendNewPostNotification(["to@example.test"], hostile("unitLabel"), hostile("postTitle"), hostile("sectionName"), HOSTILE_URL),
    ["unitLabel", "postTitle", "sectionName"],
  ],
  [
    "sendCommentNotification",
    (email) => email.sendCommentNotification("to@example.test", hostile("unitLabel"), hostile("commenterLabel"), hostile("postTitle"), HOSTILE_URL),
    ["commenterLabel", "postTitle"],
  ],
  [
    "sendStatusChangeNotification",
    (email) =>
      email.sendStatusChangeNotification("to@example.test", hostile("unitLabel"), hostile("postTitle"), hostile("oldStatus"), hostile("newStatus"), HOSTILE_URL),
    ["postTitle", "oldStatus", "newStatus"],
  ],
  ["sendMgmtRepInvite", (email) => email.sendMgmtRepInvite("to@example.test", hostile("buildingName"), hostile("tempPassword")), ["buildingName", "tempPassword"]],
  ["sendTenantRepInvite", (email) => email.sendTenantRepInvite(hostile("to"), hostile("buildingName"), hostile("tempPassword")), ["to", "buildingName", "tempPassword"]],
  ["sendBuildingSignupConfirmation", (email) => email.sendBuildingSignupConfirmation("to@example.test"), []],
  ["sendPostForwardEmail", (email) => email.sendPostForwardEmail("to@example.test", hostile("postTitle"), hostile("sectionName"), "building-id"), ["postTitle", "sectionName"]],
  [
    "sendWeeklyDigest",
    (email) =>
      email.sendWeeklyDigest("to@example.test", [{ title: hostile("title"), sectionName: hostile("sectionName"), createdAt: new Date() }], hostile("buildingName")),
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

    await email.sendPostForwardEmail("to@example.test", "Hallway light is out", "Maintenance", "building-id");

    expect(sent().html).toContain("Hallway light is out");
    expect(sent().html).toContain("Maintenance");
  });

  it("tell an invited management rep that they see public posts, not all of them", async () => {
    const email = await emailWithKey();

    await email.sendMgmtRepInvite("to@example.test", "Test Building", "temp-password");

    expect(sent().html).toContain("public posts");
    expect(sent().html).not.toContain("all posts");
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
