import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import { prisma } from "@/lib/db";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { everyRow } from "./helpers/database";
import { ACCEPTED, linksIn, REFUSED } from "./helpers/outbox";
import { pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// No email leaves the machine: the Resend client is replaced by `send`. A report goes out as
// one batch: the recipient's email first, then a copy each for the sender and the tenant rep.
const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send };
  },
}));

// The address the links in the emails are built on, wherever the tests run.
const SITE = "https://site.example.test";

// Resend takes every email unless a test says otherwise.
beforeEach(() => {
  send.mockResolvedValue(ACCEPTED);
});

/**
 * The route reads RESEND_API_KEY when it is first loaded, so it is loaded again for each
 * test, with a key unless the test is about having none. A fresh copy also starts with
 * nobody rate-limited.
 */
async function sendReportRoute(resendKey = "test-key") {
  vi.stubEnv("RESEND_API_KEY", resendKey);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
  vi.resetModules();
  return (await import("@/app/api/send-report/route")).POST;
}

const REPORT = { to: "management@example.test", subject: "No heat in 3B", message: "No heat since Monday.\nPlease send someone." };
const reportRequest = (body: unknown = REPORT, ip?: string) => apiRequest("/api/send-report", { body, ip });

type Email = { from: string; to: string; cc?: string[]; replyTo?: string[]; subject: string; html: string };

/** The emails of the one batch handed to Resend. */
function batch(): Email[] {
  expect(send).toHaveBeenCalledTimes(1);
  return send.mock.calls[0][0];
}

/** The email to the report's recipient. */
const sent = () => batch()[0];

/** The copies that went to the tenant side. */
const copies = () => batch().slice(1);

async function buildingWithTenant(building: Parameters<typeof createBuilding>[0] = {}, unit: Parameters<typeof createUnit>[1] = {}) {
  const created = await createBuilding({ name: "Test Building", address: "1 Test Street", ...building });
  const tenantRep = await createAdmin("tenant_rep", created.id, { email: "rep@example.test" });
  const tenant = await createUnit(created.id, { label: "3B", email: "tenant@example.test", firstName: "Ada", ...unit });
  return { building: created, tenantRep, tenant };
}

describe("POST /api/send-report", () => {
  it("sends a tenant's report to the recipient alone, with replies going to the tenant rep and the tenant", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    const response = await sendReport(reportRequest());

    expect(response.status).toBe(200);
    expect(sent()).toMatchObject({
      to: "management@example.test",
      replyTo: ["rep@example.test", "tenant@example.test"],
      subject: "No heat in 3B",
    });
    // Nobody is on CC: everyone on a CC line receives the same email, tracking included.
    expect(sent().cc).toBeUndefined();
    expect(sent().html).toContain("No heat since Monday.\nPlease send someone.");
    expect(sent().html).toContain("Sent by Ada (Unit 3B) at Test Building.");
  });

  it("sends the tenant and the tenant rep each a copy of their own, in the same batch", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    await sendReport(reportRequest());

    expect(copies().map(({ to }) => to)).toEqual(["tenant@example.test", "rep@example.test"]);
    for (const copy of copies()) {
      expect(copy).toMatchObject({ from: sent().from, subject: "No heat in 3B", replyTo: ["rep@example.test", "tenant@example.test"] });
      expect(copy.cc).toBeUndefined();
      expect(copy.html).toContain("No heat since Monday.\nPlease send someone.");
      expect(copy.html).toContain("This is a copy of the report sent to <strong>management@example.test</strong>.");
    }
  });

  it("escapes the message, the building, the sender and the addresses in the HTML", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant(
      { name: "Tenants & <Friends>", address: '1 "Test" <Street>' },
      { firstName: "<b>Ada</b>", lastName: "O'Brien", email: "<i>tenant</i>@example.test" },
    );
    await signInAsUnit(tenant);

    await sendReport(reportRequest({ ...REPORT, message: '</div><script>alert("x")</script><a href="https://example.test">Sign in & pay</a>' }));

    for (const { html } of batch()) {
      expect(html).toContain("&lt;/div&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&lt;a href=&quot;");
      expect(html).toContain("&quot;&gt;Sign in &amp; pay&lt;/a&gt;");
      expect(html).toContain("Tenants &amp; &lt;Friends&gt;");
      expect(html).toContain("1 &quot;Test&quot; &lt;Street&gt;");
      expect(html).toContain("Sent by &lt;b&gt;Ada&lt;/b&gt; O&#39;Brien (Unit 3B)");
      expect(html).toContain("&lt;i&gt;tenant&lt;/i&gt;@example.test");
      for (const markup of ["<script", "<b>", "<i>", "<Friends>", "<Street>"]) expect(html).not.toContain(markup);
      // The only links are the ones this site wrote: none comes from the message's markup.
      for (const link of linksIn(html)) expect(link.startsWith(`${SITE}/`)).toBe(true);
    }
    // In a copy the address the tenant typed is text, as it was typed.
    expect(copies()[0].html).toContain("&lt;a href=&quot;https://example.test&quot;&gt;Sign in &amp; pay&lt;/a&gt;");
  });

  it("quotes the building's name in the From header, so its punctuation stays part of the name", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant({ name: 'Smith, Jones & Co <rent@example.test> "East"\r\nBcc: x@example.test' });
    await signInAsUnit(tenant);

    await sendReport(reportRequest());

    expect(sent().from).toBe('"Smith, Jones & Co <rent@example.test> \\"East\\" Bcc: x@example.test via TENANTNET.NYC" <notifications@tenantnet.nyc>');
  });

  it("leaves an ordinary building name as it has always been sent, from the building's reply address when it has one", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant({ name: "449 West 125th Street", replyEmail: "449w125@example.test" });
    await signInAsUnit(tenant);

    await sendReport(reportRequest());

    expect(sent().from).toBe("449 West 125th Street via TENANTNET.NYC <449w125@example.test>");
  });

  it("says the report was not sent when Resend refuses it, which it does by returning an error", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    send.mockResolvedValue(REFUSED);

    const response = await sendReport(reportRequest());

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Failed to send email" });
  });

  it("says the report was not sent when Resend cannot be reached", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    send.mockRejectedValue(new Error("network down"));

    expect((await sendReport(reportRequest())).status).toBe(500);
  });

  it("escapes an admin sender's name too", async () => {
    const sendReport = await sendReportRoute();
    const { building } = await buildingWithTenant();
    await signInAsAdmin(await createAdmin("tenant_rep", building.id, { name: "<u>Rep</u>" }));

    await sendReport(reportRequest());

    expect(sent().html).toContain("Sent by &lt;u&gt;Rep&lt;/u&gt; at Test Building.");
  });

  it.each([
    ["a subject of 201 characters", { subject: "s".repeat(201) }],
    ["a message of 10,001 characters", { message: "m".repeat(10_001) }],
    ["a recipient of 321 characters", { to: `${"a".repeat(308)}@example.test` }],
    ["a recipient that is not an address", { to: "not-an-address" }],
    ["two recipients", { to: "one@example.test, two@example.test" }],
    ["two recipients without a space", { to: "one@example.test,two@example.test" }],
    ["a recipient with a display name around it", { to: "x<victim@example.test>" }],
    ["a subject that is not text", { subject: { text: "x" } }],
    ["a message that is not text", { message: ["x"] }],
    ["a blank message", { message: "   " }],
  ])("refuses %s, and sends nothing", async (_, change) => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    const response = await sendReport(reportRequest({ ...REPORT, ...change }));

    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("takes a recipient of 320 characters, a subject of 200 and a message of 10,000", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    const longest = { to: `${"a".repeat(307)}@example.test`, subject: "s".repeat(200), message: "m".repeat(10_000) };
    const response = await sendReport(reportRequest(longest));

    expect(response.status).toBe(200);
  });

  it("refuses a body that is not JSON", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    expect((await sendReport(apiRequest("/api/send-report", { method: "POST" }))).status).toBe(400);
  });

  it("sends ten reports an hour for a unit, wherever they come from, and no more", async () => {
    const sendReport = await sendReportRoute();
    const { building, tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    for (let n = 0; n < 10; n++) {
      expect((await sendReport(reportRequest())).status).toBe(200);
    }

    const blocked = await sendReport(reportRequest(REPORT, "203.0.113.99"));

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(send).toHaveBeenCalledTimes(10);

    // Each unit has its own allowance, even from the same address.
    await signInAsUnit(await createUnit(building.id));
    expect((await sendReport(reportRequest(REPORT, "203.0.113.99"))).status).toBe(200);
  });

  it("does not count a report that was refused against the unit", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    for (let n = 0; n < 15; n++) {
      await sendReport(reportRequest({ ...REPORT, to: "not-an-address" }));
    }

    expect((await sendReport(reportRequest())).status).toBe(200);
  });

  it("is refused for a management rep, who would be writing as the building's tenants", async () => {
    const sendReport = await sendReportRoute();
    const { building } = await buildingWithTenant();
    await signInAsAdmin(await createAdmin("mgmt_rep", building.id));

    const response = await sendReport(reportRequest());

    expect(response.status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  it("is refused without a session", async () => {
    const sendReport = await sendReportRoute();
    await buildingWithTenant();

    const response = await sendReport(reportRequest());

    expect(response.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("says so when email is not configured", async () => {
    const sendReport = await sendReportRoute("");
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    expect((await sendReport(reportRequest())).status).toBe(503);
  });
});

describe("a report that was sent is kept", () => {
  it("as it was sent, under the unit that sent it, and the answer carries its id", async () => {
    const sendReport = await sendReportRoute();
    const { building, tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    const response = await sendReport(reportRequest({ to: "  management@example.test ", subject: " No heat in 3B ", message: "\nNo heat since Monday.\nPlease send someone.\n" }));

    const stored = await prisma.report.findMany();
    expect(stored).toMatchObject([
      {
        buildingId: building.id,
        unitId: tenant.id,
        adminId: null,
        senderRole: null,
        recipient: "management@example.test",
        subject: "No heat in 3B",
        message: "No heat since Monday.\nPlease send someone.",
        copyToSender: true,
        copyToTenantRep: true,
        status: "sent",
        threadId: null,
      },
    ]);
    expect(await response.json()).toEqual({ success: true, reportId: stored[0].id });
  });

  it("without the name or the address of anyone in the building", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    await sendReport(reportRequest());

    const rows = JSON.stringify(await prisma.report.findMany());
    for (const personal of ["Ada", "tenant@example.test", "rep@example.test"]) expect(rows).not.toContain(personal);
  });

  it("under the admin and the role it had, when the tenant rep sends one", async () => {
    const sendReport = await sendReportRoute();
    const { building, tenantRep } = await buildingWithTenant();
    await signInAsAdmin(tenantRep);

    await sendReport(reportRequest());

    expect(await prisma.report.findMany()).toMatchObject([
      { buildingId: building.id, unitId: null, adminId: tenantRep.id, senderRole: "tenant_rep", copyToSender: true, copyToTenantRep: false },
    ]);
  });

  it("in the building a system admin has entered, under that role", async () => {
    const sendReport = await sendReportRoute();
    const { building } = await buildingWithTenant();
    const systemAdmin = await createAdmin("system_admin", null);
    await signInAsAdmin(systemAdmin, building.id);

    await sendReport(reportRequest());

    expect(await prisma.report.findMany()).toMatchObject([{ buildingId: building.id, adminId: systemAdmin.id, senderRole: "system_admin" }]);
  });

  it("saying which copies went out: none to the tenant rep when the tenant left that box empty, none to a sender without an address", async () => {
    const sendReport = await sendReportRoute();
    const { building, tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    await sendReport(reportRequest({ ...REPORT, ccTenantRep: false }));
    await signInAsUnit(await createUnit(building.id, { email: null }));
    await sendReport(reportRequest());

    expect(await prisma.report.findMany({ orderBy: { createdAt: "asc" }, select: { copyToSender: true, copyToTenantRep: true } })).toEqual([
      { copyToSender: true, copyToTenantRep: false },
      { copyToSender: false, copyToTenantRep: true },
    ]);
  });

  it.each<[string, { key?: string; signIn?: "tenant" | "mgmtRep" | "nobody"; body?: unknown; resend?: () => void }, number]>([
    ["Resend refuses the email", { resend: () => send.mockResolvedValue(REFUSED) }, 502],
    ["Resend cannot be reached", { resend: () => send.mockRejectedValue(new Error("network down")) }, 500],
    ["email is not configured", { key: "" }, 503],
    ["the recipient is not an address", { body: { ...REPORT, to: "not-an-address" } }, 400],
    ["the message is too long", { body: { ...REPORT, message: "m".repeat(10_001) } }, 400],
    ["a management rep asks", { signIn: "mgmtRep" }, 403],
    ["nobody is signed in", { signIn: "nobody" }, 401],
  ])("but nothing is kept when %s", async (_, { key, signIn = "tenant", body = REPORT, resend }, status) => {
    const sendReport = await sendReportRoute(key);
    const { building, tenant } = await buildingWithTenant();
    if (signIn === "tenant") await signInAsUnit(tenant);
    if (signIn === "mgmtRep") await signInAsAdmin(await createAdmin("mgmt_rep", building.id));
    resend?.();

    const response = await sendReport(reportRequest(body));

    expect(response.status).toBe(status);
    expect(await prisma.report.count()).toBe(0);
  });

  it("and not the eleventh report of an hour, which is refused", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    for (let n = 0; n < 11; n++) await sendReport(reportRequest());

    expect(await prisma.report.count()).toBe(10);
  });
});

describe("tracking: the recipient's email and nobody else's", () => {
  const LINKED = { ...REPORT, message: "Photos: https://photos.example.test/album?id=7 (taken Monday).\nHPD: https://hpd.example.test/complaint/99" };
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  const trackingImages = (html: string) => [...html.matchAll(/<img[^>]*src="([^"]*)"/g)].map((match) => match[1]);

  it("puts one invisible image in the recipient's email, at an address nobody can guess", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    await sendReport(reportRequest());

    const [image] = trackingImages(sent().html);
    expect(trackingImages(sent().html)).toHaveLength(1);
    expect(image).toMatch(new RegExp(`^${SITE}/r/o/[A-Za-z0-9_-]{43}$`));
    expect(sent().html).toMatch(/<img[^>]*width="1"[^>]*height="1"[^>]*alt=""/);
  });

  it("passes the links of the message through this site in the recipient's email, and stores where each one leads", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    await sendReport(reportRequest(LINKED));

    const wrapped = linksIn(sent().html);
    expect(wrapped).toHaveLength(2);
    for (const link of wrapped) expect(link).toMatch(new RegExp(`^${SITE}/r/l/[A-Za-z0-9_-]{43}$`));
    expect(sent().html).toContain(`<a href="${wrapped[0]}">https://photos.example.test/album?id=7</a> (taken Monday).`);
    const report = await prisma.report.findFirstOrThrow();
    expect(await prisma.reportLink.findMany({ orderBy: { url: "asc" }, omit: { id: true } })).toEqual([
      { reportId: report.id, url: "https://hpd.example.test/complaint/99", tokenHash: sha256(wrapped[1].split("/").pop()!) },
      { reportId: report.id, url: "https://photos.example.test/album?id=7", tokenHash: sha256(wrapped[0].split("/").pop()!) },
    ]);
  });

  it("sends the tenant and the tenant rep copies with no image and no wrapped link: they are not tracked", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    await sendReport(reportRequest(LINKED));

    expect(copies()).toHaveLength(2);
    const report = await prisma.report.findFirstOrThrow();
    for (const copy of copies()) {
      expect(copy.html).not.toContain("<img");
      expect(copy.html).not.toContain("/r/o/");
      expect(copy.html).not.toContain("/r/l/");
      // The addresses are there as the tenant typed them, and the one link is to the report's own page.
      expect(copy.html).toContain("Photos: https://photos.example.test/album?id=7 (taken Monday).");
      expect(linksIn(copy.html)).toEqual([`${SITE}/reports/${report.id}`]);
      expect(copy.html).toContain("The recipient&#39;s copy is tracked; this one is not.");
    }
  });

  it("tells the recipient nothing of the report's page", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    await sendReport(reportRequest(LINKED));

    const report = await prisma.report.findFirstOrThrow();
    expect(sent().html).not.toContain("/reports/");
    expect(sent().html).not.toContain(report.id);
  });

  it("keeps the hashes of its tokens and never the tokens", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    const response = await sendReport(reportRequest(LINKED));

    const tokens = [...trackingImages(sent().html), ...linksIn(sent().html)].map((address) => address.split("/").pop()!);
    expect(tokens).toHaveLength(3);
    const rows = JSON.stringify([...(await everyRow()).values()]);
    const answered = await response.text();
    for (const token of tokens) {
      expect(rows).not.toContain(token);
      expect(answered).not.toContain(token);
      expect(rows).toContain(sha256(token));
    }
    expect((await prisma.report.findFirstOrThrow()).openTokenHash).toBe(sha256(tokens[0]));
  });

  it("records an opening and a followed link through the addresses in the email, for that report", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    await sendReport(reportRequest(LINKED));
    const { GET: openRoute } = await import("@/app/r/o/[token]/route");
    const { GET: linkRoute } = await import("@/app/r/l/[token]/route");
    const token = (address: string) => ({ params: Promise.resolve({ token: address.split("/").pop()! }) });
    const [image] = trackingImages(sent().html);
    const [photos] = linksIn(sent().html);

    await openRoute(apiRequest(new URL(image).pathname), token(image));
    const followed = await linkRoute(apiRequest(new URL(photos).pathname), token(photos));

    expect(followed.headers.get("location")).toBe("https://photos.example.test/album?id=7");
    const report = await prisma.report.findFirstOrThrow({ include: { events: { orderBy: { createdAt: "asc" } } } });
    expect(report.status).toBe("opened");
    expect(report.events.map(({ kind }) => kind).sort()).toEqual(["click", "open"]);
  });

  it.each<[string, { ccTenantRep?: boolean; email?: string | null }, { replyTo: string[]; copies: string[] }]>([
    ["leaves the tenant rep's copy out when the tenant unchecks it, and still sends replies to the tenant rep", { ccTenantRep: false }, { replyTo: ["rep@example.test", "tenant@example.test"], copies: ["tenant@example.test"] }],
    ["sends a tenant without an address no copy", { email: null }, { replyTo: ["rep@example.test"], copies: ["rep@example.test"] }],
  ])("%s", async (_, { ccTenantRep = true, email = "tenant@example.test" }, expected) => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant({}, { email });
    await signInAsUnit(tenant);

    await sendReport(reportRequest({ ...REPORT, ccTenantRep }));

    expect(sent().replyTo).toEqual(expected.replyTo);
    expect(copies().map(({ to }) => to)).toEqual(expected.copies);
  });

  it("sends the tenant rep one copy of its own report, and a system admin's replies to the tenant rep as well", async () => {
    const sendReport = await sendReportRoute();
    const { building, tenantRep } = await buildingWithTenant();
    await signInAsAdmin(tenantRep);
    await sendReport(reportRequest());
    expect(sent().replyTo).toEqual(["rep@example.test"]);
    expect(copies().map(({ to }) => to)).toEqual(["rep@example.test"]);

    send.mockClear();
    await signInAsAdmin(await createAdmin("system_admin", null, { email: "system@example.test" }), building.id);
    await sendReport(reportRequest());
    expect(sent().replyTo).toEqual(["rep@example.test", "system@example.test"]);
    expect(copies().map(({ to }) => to)).toEqual(["system@example.test"]);
  });

  it("keeps no link and no report when Resend refuses the batch", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);
    send.mockResolvedValue(REFUSED);

    await sendReport(reportRequest(LINKED));

    expect(await prisma.reportLink.count()).toBe(0);
    expect(await prisma.report.count()).toBe(0);
  });
});

describe("the dashboard", () => {
  it("offers Send report to tenants and the tenant rep, and not to a management rep", async () => {
    const { building, tenant, tenantRep } = await buildingWithTenant();

    await signInAsUnit(tenant);
    expect(pageText(await DashboardPage())).toContain("/send-report");
    await signInAsAdmin(tenantRep);
    expect(pageText(await DashboardPage())).toContain("/send-report");
    await signInAsAdmin(await createAdmin("mgmt_rep", building.id));
    expect(pageText(await DashboardPage())).not.toContain("/send-report");
  });
});
