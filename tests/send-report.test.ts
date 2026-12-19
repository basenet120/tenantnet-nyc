import { beforeEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import { prisma } from "@/lib/db";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { ACCEPTED, REFUSED } from "./helpers/outbox";
import { pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// No email leaves the machine: the Resend client is replaced by `send`.
const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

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
  vi.resetModules();
  return (await import("@/app/api/send-report/route")).POST;
}

const REPORT = { to: "management@example.test", subject: "No heat in 3B", message: "No heat since Monday.\nPlease send someone." };
const reportRequest = (body: unknown = REPORT, ip?: string) => apiRequest("/api/send-report", { body, ip });

/** The one email handed to Resend. */
function sent(): { from: string; to: string; cc?: string[]; replyTo?: string; subject: string; html: string } {
  expect(send).toHaveBeenCalledTimes(1);
  return send.mock.calls[0][0];
}

async function buildingWithTenant(building: Parameters<typeof createBuilding>[0] = {}, unit: Parameters<typeof createUnit>[1] = {}) {
  const created = await createBuilding({ name: "Test Building", address: "1 Test Street", ...building });
  const tenantRep = await createAdmin("tenant_rep", created.id, { email: "rep@example.test" });
  const tenant = await createUnit(created.id, { label: "3B", email: "tenant@example.test", firstName: "Ada", ...unit });
  return { building: created, tenantRep, tenant };
}

describe("POST /api/send-report", () => {
  it("sends a tenant's report, with a copy to them and to the tenant rep", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant();
    await signInAsUnit(tenant);

    const response = await sendReport(reportRequest());

    expect(response.status).toBe(200);
    expect(sent()).toMatchObject({
      to: "management@example.test",
      cc: ["tenant@example.test", "rep@example.test"],
      replyTo: "rep@example.test",
      subject: "No heat in 3B",
    });
    expect(sent().html).toContain("No heat since Monday.\nPlease send someone.");
    expect(sent().html).toContain("Sent by Ada (Unit 3B) at Test Building.");
  });

  it("escapes the message, the building, the sender and the addresses in the HTML", async () => {
    const sendReport = await sendReportRoute();
    const { tenant } = await buildingWithTenant(
      { name: "Tenants & <Friends>", address: '1 "Test" <Street>' },
      { firstName: "<b>Ada</b>", lastName: "O'Brien", email: "<i>tenant</i>@example.test" },
    );
    await signInAsUnit(tenant);

    await sendReport(reportRequest({ ...REPORT, message: '</div><script>alert("x")</script><a href="https://example.test">Sign in & pay</a>' }));

    const { html } = sent();
    expect(html).toContain("&lt;/div&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&lt;a href=&quot;https://example.test&quot;&gt;Sign in &amp; pay&lt;/a&gt;");
    expect(html).toContain("Tenants &amp; &lt;Friends&gt;");
    expect(html).toContain("1 &quot;Test&quot; &lt;Street&gt;");
    expect(html).toContain("Sent by &lt;b&gt;Ada&lt;/b&gt; O&#39;Brien (Unit 3B)");
    expect(html).toContain("&lt;i&gt;tenant&lt;/i&gt;@example.test");
    for (const markup of ["<script", "<a href", "<b>", "<i>", "<Friends>", "<Street>"]) expect(html).not.toContain(markup);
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
