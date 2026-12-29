import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as markRoute } from "@/app/api/reports/[id]/route";
import { GET as linkRoute } from "@/app/r/l/[token]/route";
import { GET as openRoute } from "@/app/r/o/[token]/route";
import ReportPage from "@/app/reports/[id]/page";
import { appStrings } from "@/i18n/strings";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { agentClass, coarseRegion, LINK_LIMIT, newTrackingToken, trackingTokenHash, wrapLinks } from "@/lib/report-tracking";
import { readReport } from "@/lib/reports";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { pageText } from "./helpers/page";
import { createReport } from "./helpers/reports";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Open and click tracking of sent reports. The two addresses under /r/ are the only ones in
// the app that anyone on the internet is meant to call: they take a token nobody can guess,
// answer the same whether or not it exists, read nothing else from the caller, and keep no
// IP address. What the emails themselves carry is in send-report.test.ts.

const GMAIL = "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SCANNER = "Barracuda Sentinel (EE)";
const STORED_URL = "https://example.test/photos?id=7&size=large";

/** A building with a report by unit 3B, sent with a tracking image and one wrapped link. */
async function trackedReport(overrides: Parameters<typeof createReport>[1] = {}) {
  const building = await createBuilding();
  const unit = await createUnit(building.id, { label: "3B" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const open = newTrackingToken();
  const followed = newTrackingToken();
  const report = await createReport(building.id, { unitId: unit.id, openTokenHash: open.hash, ...overrides });
  const link = await prisma.reportLink.create({ data: { reportId: report.id, tokenHash: followed.hash, url: STORED_URL } });
  return { building, unit, tenantRep, report, link, openToken: open.token, linkToken: followed.token };
}

type Asked = { agent?: string; ip?: string; headers?: Record<string, string>; method?: string; query?: string };

const request = (path: string, { agent = CHROME, ip, headers, method, query = "" }: Asked = {}) =>
  apiRequest(`${path}${query}`, { ip, method, headers: { "user-agent": agent, ...headers } });

/** Events are told apart by their time, to the millisecond: no two requests here share one. */
async function afterAMoment(response: Promise<Response>) {
  const answered = await response;
  await new Promise((resolve) => setTimeout(resolve, 2));
  return answered;
}
const open = (token: string, asked?: Asked) => afterAMoment(openRoute(request("/r/o/x", asked), { params: Promise.resolve({ token }) }));
const follow = (token: string, asked?: Asked) => afterAMoment(linkRoute(request("/r/l/x", asked), { params: Promise.resolve({ token }) }));

// The address the emails' links are built on, wherever the tests run.
const SITE = "https://site.example.test";
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
});

const events = () => prisma.emailEvent.findMany({ orderBy: { createdAt: "asc" }, omit: { id: true, createdAt: true } });
const statusOf = async (id: string) => (await prisma.report.findUniqueOrThrow({ where: { id } })).status;

/** Everything a caller can tell from an answer. */
async function answer(response: Response) {
  return { status: response.status, headers: [...response.headers.entries()].sort(), body: Buffer.from(await response.arrayBuffer()).toString("base64") };
}

const onVercel = () => vi.stubEnv("VERCEL", "1");
const FROM_NEW_YORK = { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "NY", "x-vercel-ip-city": "New%20York", "x-vercel-ip-postal-code": "10027", "x-vercel-ip-latitude": "40.81" };

describe("GET /r/o/[token]", () => {
  it("answers with a transparent 1×1 image that is not to be cached, and records that the report was opened", async () => {
    const f = await trackedReport();
    onVercel();

    const response = await open(f.openToken, { agent: GMAIL, headers: FROM_NEW_YORK });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/gif");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 6).toString()).toBe("GIF89a");
    expect(await events()).toEqual([{ reportId: f.report.id, kind: "open", linkId: null, region: "US-NY", agentClass: "mail_proxy" }]);
    expect(await statusOf(f.report.id)).toBe("opened");
  });

  it("answers a token that was never issued, and one that is no token at all, exactly as it answers a real one, and records nothing for them", async () => {
    const f = await trackedReport();
    const real = await answer(await open(f.openToken));
    const before = await everyRow();

    const neverIssued = await answer(await open(newTrackingToken().token));
    const noToken = await answer(await open("../../api/admin/units"));
    const aReportId = await answer(await open(f.report.id));
    const aLinkToken = await answer(await open(f.linkToken));

    for (const other of [neverIssued, noToken, aReportId, aLinkToken]) expect(other).toEqual(real);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("keeps no IP address and no user-agent text: not in a row, not in a log", async () => {
    const f = await trackedReport();
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level));
    const before = await everyRow();

    await open(f.openToken, { ip: "203.0.113.77", agent: `${CHROME} SecretBrowser/9`, headers: { "x-real-ip": "203.0.113.77", "x-vercel-forwarded-for": "203.0.113.77" } });

    const changes = JSON.stringify(rowsChanged(before, await everyRow()));
    const logged = inspect(logs.flatMap((log) => log.mock.calls), { depth: 6 });
    expect(changes).toContain(f.report.id);
    for (const identifying of ["203.0.113.77", "203.0.113", "SecretBrowser", "Chrome/131", "Mozilla"]) {
      expect(changes).not.toContain(identifying);
      expect(logged).not.toContain(identifying);
    }
    expect(await events()).toMatchObject([{ agentClass: "browser", region: null }]);
  });

  it("answers the same when the event cannot be recorded, and logs nothing of the request", async () => {
    const f = await trackedReport();
    const real = await answer(await open(f.openToken));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error(`the database is gone (${f.openToken})`));

    const failed = await answer(await open(f.openToken, { ip: "203.0.113.77" }));
    const followed = await follow(f.linkToken, { ip: "203.0.113.77" });

    expect(failed).toEqual(real);
    expect(followed.headers.get("location")).toBe(STORED_URL);
    // inspect(), not JSON: an Error that was logged has to be read with its message.
    const logged = inspect(errors.mock.calls, { depth: 6 });
    expect(errors).toHaveBeenCalledTimes(2);
    expect(logged).toContain("[tracking]");
    for (const secret of [f.openToken, f.linkToken, trackingTokenHash(f.openToken), trackingTokenHash(f.linkToken), "203.0.113.77", "Mozilla"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("takes the region from the platform's headers, a country and a state and nothing finer, and only on the platform", async () => {
    const f = await trackedReport();

    // Not on Vercel: a header of that name is whatever the caller sent.
    await open(f.openToken, { headers: FROM_NEW_YORK });
    onVercel();
    await open(f.openToken, { headers: FROM_NEW_YORK });
    await open(f.openToken, { headers: { "x-vercel-ip-country": "DE" } });
    await open(f.openToken, { headers: { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "New York; DROP" } });
    await open(f.openToken, { headers: { "x-vercel-ip-country": "<script>", "x-vercel-ip-country-region": "NY" } });
    await open(f.openToken);

    expect((await events()).map((event) => event.region)).toEqual([null, "US-NY", "DE", "US", null, null]);
    expect(JSON.stringify(await prisma.emailEvent.findMany())).not.toMatch(/New.?York|10027|40\.81/);
  });

  it("records a scanner's request for what it is, and does not call the report opened for it", async () => {
    const f = await trackedReport();

    await open(f.openToken, { agent: SCANNER });

    expect(await events()).toMatchObject([{ kind: "open", agentClass: "automated" }]);
    expect(await statusOf(f.report.id)).toBe("sent");
  });

  it.each(["replied", "resolved", "unresolved"] as const)("leaves a report that was marked %s as it is", async (status) => {
    const f = await trackedReport({ status });

    await open(f.openToken);

    expect(await events()).toHaveLength(1);
    expect(await statusOf(f.report.id)).toBe(status);
  });

  it("reads nothing else from the caller: not the query, not a session", async () => {
    const f = await trackedReport();
    const other = await trackedReport();
    await signInAsAdmin(other.tenantRep);

    await open(f.openToken, { query: `?report=${other.report.id}&token=${other.openToken}&kind=click&region=ZZ-TOP&agentClass=browser` });

    expect(await events()).toEqual([{ reportId: f.report.id, kind: "open", linkId: null, region: null, agentClass: "browser" }]);
  });

  it("does not record a HEAD request", async () => {
    const f = await trackedReport();

    const response = await open(f.openToken, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(await events()).toEqual([]);
  });

  it("refuses the 121st request of a minute from one address, whatever it asks for", async () => {
    const f = await trackedReport();
    const ip = "198.51.100.20";
    for (let n = 0; n < 60; n++) {
      expect((await open(newTrackingToken().token, { ip })).status).toBe(200);
      expect((await follow(newTrackingToken().token, { ip })).status).toBe(302);
    }

    const blocked = [await open(f.openToken, { ip }), await follow(f.linkToken, { ip }), await open("not-a-token", { ip })];

    for (const response of blocked) {
      expect(response.status).toBe(429);
      expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(await response.text()).toBe("");
    }
    expect(await events()).toEqual([]);
    // Another address is still answered.
    expect((await open(f.openToken)).status).toBe(200);
  });

  it("records thirty requests an hour for one token and answers the rest the same without recording them", async () => {
    const f = await trackedReport();
    const first = await answer(await open(f.openToken));
    for (let n = 1; n < 30; n++) await open(f.openToken);
    expect(await prisma.emailEvent.count()).toBe(30);

    const later = await answer(await open(f.openToken));

    expect(later).toEqual(first);
    expect(await prisma.emailEvent.count()).toBe(30);
    // The report's link has its own token, and its own allowance.
    await follow(f.linkToken);
    expect(await prisma.emailEvent.count()).toBe(31);
  });

  it("stops recording at five hundred events for one report", async () => {
    const f = await trackedReport();
    await prisma.emailEvent.createMany({ data: Array.from({ length: 499 }, () => ({ reportId: f.report.id, kind: "open" as const, agentClass: "browser" })) });

    await open(f.openToken);
    await follow(f.linkToken);

    expect(await prisma.emailEvent.count()).toBe(500);
  });
});

describe("GET /r/l/[token]", () => {
  it("redirects to the address stored when the report was sent, and records that the link was followed", async () => {
    const f = await trackedReport();
    onVercel();

    const response = await follow(f.linkToken, { headers: FROM_NEW_YORK });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(STORED_URL);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await events()).toEqual([{ reportId: f.report.id, kind: "click", linkId: f.link.id, region: "US-NY", agentClass: "browser" }]);
    expect(await statusOf(f.report.id)).toBe("opened");
  });

  it.each([
    ["a url in the query", { query: "?url=https://evil.example/&next=https://evil.example/&redirect=//evil.example" }],
    ["a forwarded host", { headers: { "x-forwarded-host": "evil.example", host: "evil.example", "x-forwarded-proto": "http" } }],
    ["a referer", { headers: { referer: "https://evil.example/", origin: "https://evil.example" } }],
  ])("never redirects to an address taken from the request: %s", async (_, asked) => {
    const f = await trackedReport();

    const known = await follow(f.linkToken, asked);
    const unknown = await follow(newTrackingToken().token, asked);

    expect(known.headers.get("location")).toBe(STORED_URL);
    expect(unknown.headers.get("location")).toBe(SITE);
    expect(JSON.stringify([[...known.headers.entries()], [...unknown.headers.entries()]])).not.toContain("evil");
  });

  it("sends a token that was never issued to the site's own front page, with the same kind of answer, and records nothing", async () => {
    const f = await trackedReport();
    const real = await answer(await follow(f.linkToken));
    const before = await everyRow();

    for (const token of [newTrackingToken().token, "not-a-token", f.link.id, f.openToken]) {
      const other = await answer(await follow(token));
      expect(other.status).toBe(302);
      expect(other.body).toBe(real.body);
      expect(other.headers.map(([name]) => name)).toEqual(real.headers.map(([name]) => name));
      expect(Object.fromEntries(other.headers).location).toBe(SITE);
    }
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("redirects a HEAD request and a scanner too, without calling the report opened", async () => {
    const f = await trackedReport();

    const head = await follow(f.linkToken, { method: "HEAD" });
    const scanner = await follow(f.linkToken, { agent: SCANNER });

    expect(head.headers.get("location")).toBe(STORED_URL);
    expect(scanner.headers.get("location")).toBe(STORED_URL);
    expect(await events()).toMatchObject([{ kind: "click", agentClass: "automated" }]);
    expect(await statusOf(f.report.id)).toBe("sent");
  });
});

describe("agentClass", () => {
  it.each([
    [GMAIL, "mail_proxy"],
    ["YahooMailProxy; https://help.yahoo.com/kb/yahoo-mail-proxy-SLN28749.html", "mail_proxy"],
    // Apple's Mail Privacy Protection loads images through relays that say only this.
    ["Mozilla/5.0", "mail_proxy"],
    [CHROME, "browser"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0", "browser"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "browser"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", "mail_app"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", "mail_app"],
    ["Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17928; Pro)", "mail_app"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Thunderbird/128.5.0", "mail_app"],
    [SCANNER, "automated"],
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "automated"],
    ["curl/8.7.1", "automated"],
    ["python-requests/2.32.3", "automated"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36", "automated"],
    ["Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "automated"],
    ["something nobody has heard of", "unknown"],
    ["", "unknown"],
    [null, "unknown"],
  ])("%s is %s", (userAgent, expected) => {
    expect(agentClass(userAgent)).toBe(expected);
  });

  it("is one of five words whatever it is given", () => {
    const classes = ["mail_proxy", "mail_app", "browser", "automated", "unknown"];
    for (const text of ["x".repeat(100_000), "<script>alert(1)</script>", "bot\u0000", "Mozilla/5.0 ".repeat(5000)]) {
      expect(classes).toContain(agentClass(text));
    }
  });
});

describe("coarseRegion", () => {
  it("is null anywhere but on the platform that sets the headers", () => {
    expect(coarseRegion(new Headers(FROM_NEW_YORK))).toBeNull();
    onVercel();
    expect(coarseRegion(new Headers(FROM_NEW_YORK))).toBe("US-NY");
    expect(coarseRegion(new Headers({ "x-vercel-ip-country": "us" }))).toBeNull();
    expect(coarseRegion(new Headers({ "x-vercel-ip-country-region": "NY" }))).toBeNull();
    expect(coarseRegion(new Headers())).toBeNull();
  });
});

describe("wrapLinks", () => {
  it("wraps each web address in a link through this site, and escapes everything else", () => {
    const { html, links } = wrapLinks("Photos: https://example.test/a?b=1&c=2, and <b>see</b> <http://example.test/plain>.");

    expect(links.map(({ url }) => url)).toEqual(["https://example.test/a?b=1&c=2", "http://example.test/plain"]);
    expect(html).toBe(
      `Photos: <a href="${SITE}/r/l/${links[0].token}">https://example.test/a?b=1&amp;c=2</a>, and &lt;b&gt;see&lt;/b&gt; &lt;<a href="${SITE}/r/l/${links[1].token}">http://example.test/plain</a>&gt;.`,
    );
    for (const link of links) {
      expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(link.tokenHash).toBe(createHash("sha256").update(link.token).digest("hex"));
      expect(trackingTokenHash(link.token)).toBe(link.tokenHash);
    }
  });

  it("gives an address that appears twice one link", () => {
    const { html, links } = wrapLinks("https://example.test/x then https://example.test/x");

    expect(links).toHaveLength(1);
    expect(html.split(links[0].token)).toHaveLength(3);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://example.test/file",
    "mailto:someone@example.test",
    "file:///etc/passwd",
    "www.example.test",
    "https://",
    "http://[not-a-host",
    `https://example.test/${"a".repeat(2100)}`,
  ])("leaves %s as text", (text) => {
    const { html, links } = wrapLinks(`See ${text} now`);

    expect(links).toEqual([]);
    expect(html).not.toContain("<a ");
  });

  it(`wraps the first ${LINK_LIMIT} addresses of a message and leaves the rest as text`, () => {
    const { html, links } = wrapLinks(Array.from({ length: LINK_LIMIT + 5 }, (_, n) => `https://example.test/${n}`).join("\n"));

    expect(links).toHaveLength(LINK_LIMIT);
    expect(html.match(/<a /g)).toHaveLength(LINK_LIMIT);
    expect(html).toContain(`https://example.test/${LINK_LIMIT + 4}`);
  });

  it("gives every token once", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newTrackingToken().token));
    expect(tokens.size).toBe(200);
  });
});

describe("the timeline of a tracked report", () => {
  async function opened() {
    const f = await trackedReport();
    await open(f.openToken, { agent: SCANNER });
    await open(f.openToken, { agent: GMAIL });
    await follow(f.linkToken);
    await open(f.openToken);
    return f;
  }

  it("shows the sender and the tenant rep each event, with the link that was followed, and counts the opens that were not a machine's", async () => {
    const f = await opened();

    for (const signIn of [() => signInAsUnit(f.unit), () => signInAsAdmin(f.tenantRep)]) {
      await signIn();
      const report = (await readReport((await getSession())!, f.report.id))!;

      expect(report.tracked).toBe(true);
      expect(report.timeline.map((entry) => entry.kind)).toEqual(["sent", "open", "open", "click", "open"]);
      expect(report.timeline.slice(1)).toMatchObject([
        { kind: "open", agent: "automated", region: null },
        { kind: "open", agent: "mail_proxy" },
        { kind: "click", agent: "browser", url: STORED_URL },
        { kind: "open", agent: "browser" },
      ]);
      expect(report.opens).toMatchObject({ count: 2, clicks: 1 });
      expect(report.opens.first).toEqual(report.timeline[2].at);
      expect(report.opens.last).toEqual(report.timeline[4].at);
      expect(report.status).toBe("opened");
    }
  });

  it("says on the page what an event shows and what it does not", async () => {
    const f = await opened();
    await signInAsUnit(f.unit);

    const text = pageText(await ReportPage({ params: Promise.resolve({ id: f.report.id }) }));

    expect(text).toContain(appStrings.report_tracking_note);
    expect(appStrings.report_tracking_note).toMatch(/does not show/);
    expect(text).toContain(appStrings.report_agent_automated);
    expect(text).toContain(STORED_URL);
  });

  it("holds no token, and nothing that says where the tracking addresses are", async () => {
    const f = await opened();
    await signInAsUnit(f.unit);

    const view = JSON.stringify(await readReport((await getSession())!, f.report.id));

    for (const secret of [f.openToken, f.linkToken, trackingTokenHash(f.openToken), trackingTokenHash(f.linkToken), "/r/o/", "/r/l/"]) {
      expect(view).not.toContain(secret);
    }
  });

  it("is waiting as opened, not as sent, when a mark on an opened report is taken back", async () => {
    const f = await trackedReport();
    const mark = (status: string) => markRoute(apiRequest("/api/reports/x", { method: "PATCH", body: { status } }), { params: Promise.resolve({ id: f.report.id }) });
    await signInAsUnit(f.unit);
    await open(f.openToken, { agent: SCANNER });
    await mark("replied");

    // Only a scanner has asked so far: taking the mark back gives "sent".
    expect(await (await mark("sent")).json()).toEqual({ status: "sent" });

    await mark("replied");
    await open(f.openToken);
    expect(await (await mark("sent")).json()).toEqual({ status: "opened" });
  });

  it("is kept as it was recorded: the database refuses a change to an event", async () => {
    const f = await opened();
    const event = await prisma.emailEvent.findFirstOrThrow();

    await expect(prisma.emailEvent.update({ where: { id: event.id }, data: { agentClass: "browser", region: "US-NY" } })).rejects.toThrow(/only ever added to/);
    expect(await prisma.emailEvent.count({ where: { reportId: f.report.id } })).toBe(4);
  });
});

describe("the send form", () => {
  // A Client Component cannot be run here. Its source can be read: the disclosure is part of
  // the form, above the button that sends, and says what is recorded and who is not tracked.
  it("says that the report is tracked, before the button that sends it", () => {
    const form = readFileSync("src/app/send-report/page.tsx", "utf8");

    expect(form.indexOf('t("report_tracked_title")')).toBeGreaterThan(-1);
    expect(form.indexOf('t("report_tracked_desc")')).toBeGreaterThan(form.indexOf('t("report_tracked_title")'));
    expect(form.indexOf('type="submit"')).toBeGreaterThan(form.indexOf('t("report_tracked_desc")'));
    expect(appStrings.report_tracked_title).toBe("This report is tracked");
    for (const said of ["invisible image", "links", "the time", "approximate region", "kind of program", "No IP address", "recipient is not told", "not tracked"]) {
      expect(appStrings.report_tracked_desc).toContain(said);
    }
  });
});
