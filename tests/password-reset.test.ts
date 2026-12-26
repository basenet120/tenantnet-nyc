import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// after() only works inside a real request: the work it is given waits for runAfterResponse().
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

// No email leaves the machine. `mail.client` stands in for the email service; null is a
// deployment that has no key for it.
const mail = vi.hoisted(() => ({ client: null as { emails: { send: (email: unknown) => unknown } } | null }));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  get resend() {
    return mail.client;
  },
}));

import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { POST as forgotPassword } from "@/app/api/auth/forgot-password/route";
import { POST as resetPasswordRoute } from "@/app/api/auth/reset-password/route";
import { POST as tenantLogin } from "@/app/api/auth/tenant/route";
import { PATCH as changeSettings } from "@/app/api/settings/route";
import { createAdminSession, createUnitSession, sessionTokenHash } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { PASSWORD_RESET_MINUTES, createPasswordResetToken, resetPassword } from "@/lib/password-reset";
import { passwordHashFor, cheapPasswordHashing } from "./helpers/accounts";
import { afterResponseTasks, forgetAfterResponse, runAfterResponse } from "./helpers/after-response";
import { requestCookies } from "./helpers/cookies";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

cheapPasswordHashing();

const PASSWORD = "the-old-password";
const NEW_PASSWORD = "a-brand-new-password";
const SITE = "https://tenantnet.test";

const send = vi.fn();

beforeEach(() => {
  forgetAfterResponse();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
  send.mockResolvedValue({ data: { id: "email-1" }, error: null });
  mail.client = { emails: { send } };
});

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const forgot = (email: unknown, ip?: string) =>
  forgotPassword(apiRequest("/api/auth/forgot-password", { body: { email }, ip }));

/** Asks for a link and lets the work that follows the response finish. */
async function forgotAndWait(email: unknown, ip?: string) {
  const response = await forgot(email, ip);
  await runAfterResponse();
  return response;
}

const reset = (token: unknown, password: unknown, ip?: string) =>
  resetPasswordRoute(apiRequest("/api/auth/reset-password", { body: { token, password }, ip }));

type SentEmail = { from: string; to: string; subject: string; html: string };
const sentEmails = () => send.mock.calls.map(([email]) => email as SentEmail);

/** The reset links in an email, in order. */
const linksIn = (email: SentEmail) => [...email.html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
const tokenIn = (link: string) => link.slice(link.indexOf("#token=") + "#token=".length);

// The limit on links per account keeps its counts for the whole file, so every test asks
// about an address of its own.
let accounts = 0;

async function unitWithPassword(overrides: Parameters<typeof createUnit>[1] = {}) {
  const building = await createBuilding();
  const n = ++accounts;
  const unit = await createUnit(building.id, {
    label: "3B",
    firstName: "Maria",
    email: `tenant-${n}@example.test`,
    username: `tenant_${n}`,
    passwordHash: await passwordHashFor(PASSWORD),
    ...overrides,
  });
  return { ...unit, email: unit.email!, username: unit.username! };
}

async function adminWithPassword(
  role: "tenant_rep" | "mgmt_rep" | "system_admin" = "tenant_rep",
  overrides: Parameters<typeof createAdmin>[2] = {},
) {
  const building = await createBuilding();
  return createAdmin(role, role === "system_admin" ? null : building.id, {
    email: `rep-${++accounts}@example.test`,
    passwordHash: await passwordHashFor(PASSWORD),
    ...overrides,
  });
}

const unitPassword = async (unit: { id: string }) => (await prisma.unit.findUniqueOrThrow({ where: { id: unit.id } })).passwordHash!;
const adminPassword = async (admin: { id: string }) => (await prisma.admin.findUniqueOrThrow({ where: { id: admin.id } })).passwordHash;

const signInAsTenant = (username: string, password: string) =>
  tenantLogin(apiRequest("/api/auth/tenant", { body: { username, password } }));

describe("POST /api/auth/forgot-password", () => {
  it("emails a unit one link, and keeps only a hash of its token", async () => {
    const unit = await unitWithPassword({ email: "maria.lopez@example.test" });

    const response = await forgotAndWait("  Maria.Lopez@Example.TEST ");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    const [email, ...others] = sentEmails();
    expect(others).toEqual([]);
    expect(email).toMatchObject({ to: "maria.lopez@example.test", subject: "Reset your TENANTNET.NYC password" });
    const [link, ...otherLinks] = linksIn(email);
    expect(otherLinks).toEqual([]);
    expect(link).toMatch(new RegExp(`^${SITE}/auth/reset-password#token=[0-9a-f]{64}$`));

    const rows = await prisma.passwordResetToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ unitId: unit.id, adminId: null, tokenHash: sha256(tokenIn(link)) });
    expect(JSON.stringify(rows)).not.toContain(tokenIn(link));

    const lifetime = rows[0].expiresAt.getTime() - Date.now();
    expect(PASSWORD_RESET_MINUTES).toBe(60);
    expect(lifetime).toBeGreaterThan(59 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(60 * 60_000);
  });

  it.each(["tenant_rep", "mgmt_rep", "system_admin"] as const)("emails a %s a link for their admin account", async (role) => {
    const admin = await adminWithPassword(role);

    await forgotAndWait(admin.email.toUpperCase());

    const [link] = linksIn(sentEmails()[0]);
    expect(await prisma.passwordResetToken.findMany()).toMatchObject([
      { adminId: admin.id, unitId: null, tokenHash: sha256(tokenIn(link)) },
    ]);
  });

  it("sends one email with a link for each account when a unit and an admin share the address", async () => {
    const unit = await unitWithPassword({ email: "both@example.test" });
    const admin = await adminWithPassword("tenant_rep", { email: "both@example.test" });

    await forgotAndWait("both@example.test");

    expect(sentEmails()).toHaveLength(1);
    const [unitLink, adminLink, ...rest] = linksIn(sentEmails()[0]);
    expect(rest).toEqual([]);
    expect(sentEmails()[0].html).toContain("Reset Tenant Password");
    expect(sentEmails()[0].html).toContain("Reset Admin Password");
    expect(await prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(tokenIn(unitLink)) } })).toMatchObject({ unitId: unit.id });
    expect(await prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(tokenIn(adminLink)) } })).toMatchObject({ adminId: admin.id });

    // Each link resets its own account and leaves the other one alone.
    expect((await reset(tokenIn(unitLink), NEW_PASSWORD)).status).toBe(200);
    expect(await bcrypt.compare(NEW_PASSWORD, await unitPassword(unit))).toBe(true);
    expect(await bcrypt.compare(PASSWORD, await adminPassword(admin))).toBe(true);
    expect((await reset(tokenIn(adminLink), "another-new-password")).status).toBe(200);
    expect(await bcrypt.compare("another-new-password", await adminPassword(admin))).toBe(true);
  });

  it("gives the same answer whether or not the address has an account, and then sends nothing", async () => {
    const unit = await unitWithPassword();
    const building = await createBuilding();
    // Rows that have an address but no account to reset.
    await createUnit(building.id, { isRegistered: false, email: "scanned.only@example.test", passwordHash: await passwordHashFor(PASSWORD) });
    await createUnit(building.id, { email: "no.password@example.test", passwordHash: null });

    const known = await forgotAndWait(unit.email);
    const answers = [
      await forgotAndWait("nobody@example.test"),
      await forgotAndWait("scanned.only@example.test"),
      await forgotAndWait("no.password@example.test"),
    ];

    const expected = { status: known.status, body: await known.text(), headers: [...known.headers] };
    for (const answer of answers) {
      expect({ status: answer.status, body: await answer.text(), headers: [...answer.headers] }).toEqual(expected);
    }
    expect(sentEmails().map((email) => email.to)).toEqual([unit.email]);
    expect(await prisma.passwordResetToken.count()).toBe(1);
  });

  // What the caller can time is the request. Everything that depends on the account happens
  // after the response has been sent.
  it("answers before it looks the account up", async () => {
    const unit = await unitWithPassword();
    const find = vi.spyOn(prisma.unit, "findUnique");

    await forgot(unit.email);
    await forgot("nobody-at-all@example.test");

    expect(afterResponseTasks()).toBe(2);
    expect(find).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.passwordResetToken.count()).toBe(0);

    await runAfterResponse();
    expect(sentEmails()).toHaveLength(1);
  });

  it.each([
    ["nothing", undefined],
    ["an empty address", "  "],
    ["text with no @", "maria"],
    ["a display name", "Maria <maria@example.test>"],
    ["two addresses", "maria@example.test,rep@example.test"],
    ["a list", ["maria@example.test"]],
    ["more than 320 characters", `${"m".repeat(310)}@example.test`],
  ])("answers %s with 400 and does nothing", async (_case, email) => {
    await unitWithPassword();

    const response = await forgotAndWait(email);

    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.passwordResetToken.count()).toBe(0);
  });

  it("answers a body that is not JSON with 400", async () => {
    const response = await forgotPassword(
      apiRequest("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" } }),
    );

    expect(response.status).toBe(400);
  });

  it("refuses the sixth request from one address in fifteen minutes", async () => {
    const ip = "203.0.113.50";
    for (let request = 0; request < 5; request++) {
      expect((await forgot(`someone-${request}@example.test`, ip)).status).toBe(200);
    }

    const blocked = await forgot("someone-else@example.test", ip);
    const elsewhere = await forgot("someone-else@example.test", "203.0.113.51");

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(elsewhere.status).toBe(200);
  });

  // Asked from many places, one address still gets three emails an hour and no more. The
  // answer does not change: a different one would say that someone had been asking.
  it("sends one account three links an hour, however the address is typed, and answers the same after that", async () => {
    await unitWithPassword({ email: "limited@example.test" });
    await adminWithPassword("tenant_rep", { email: "other@example.test" });
    const first = await forgotAndWait("limited@example.test");
    await forgotAndWait("Limited@Example.Test");
    await forgotAndWait(" LIMITED@EXAMPLE.TEST ");
    expect(sentEmails()).toHaveLength(3);

    const fourth = await forgotAndWait("limited@example.test");

    expect(fourth.status).toBe(first.status);
    expect(await fourth.text()).toBe(await first.text());
    expect(sentEmails()).toHaveLength(3);
    expect(await prisma.passwordResetToken.count()).toBe(3);

    // Another account is not held back by it.
    await forgotAndWait("other@example.test");
    expect(sentEmails().at(-1)!.to).toBe("other@example.test");
  });

  it("makes no token on a deployment that cannot send email", async () => {
    const unit = await unitWithPassword();
    mail.client = null;

    const response = await forgotAndWait(unit.email);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await prisma.passwordResetToken.count()).toBe(0);
  });

  it("clears out links that have expired", async () => {
    const unit = await unitWithPassword();
    await prisma.passwordResetToken.create({
      data: { tokenHash: "e".repeat(64), unitId: unit.id, expiresAt: new Date(Date.now() - 1000) },
    });

    await forgotAndWait(unit.email);

    const rows = await prisma.passwordResetToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).not.toBe("e".repeat(64));
  });

  describe("never writes a link or a token to the log", () => {
    const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

    function logged() {
      return LEVELS.flatMap((level) => vi.mocked(console[level]).mock.calls)
        .flat()
        .map((value) => (value instanceof Error ? `${value.stack} ${JSON.stringify(value)}` : JSON.stringify(value) ?? String(value)))
        .join("\n");
    }

    beforeEach(() => {
      for (const level of LEVELS) vi.spyOn(console, level).mockImplementation(() => {});
    });

    it("when the email is sent", async () => {
      const unit = await unitWithPassword();

      await forgotAndWait(unit.email);

      const token = tokenIn(linksIn(sentEmails()[0])[0]);
      expect(logged()).not.toContain(token);
      expect(logged()).not.toContain("reset-password");
    });

    it("when the email service refuses the email and repeats it in its answer", async () => {
      const unit = await unitWithPassword();
      send.mockImplementation(async (email: SentEmail) => ({
        data: null,
        error: { name: "validation_error", statusCode: 422, message: `Invalid html: ${email.html}` },
      }));

      await forgotAndWait(unit.email);

      const token = tokenIn(linksIn(sentEmails()[0])[0]);
      expect(logged()).toContain("validation_error");
      expect(logged()).not.toContain(token);
      expect(logged()).not.toContain("reset-password");
    });

    it("when sending throws an error that carries the email", async () => {
      const unit = await unitWithPassword();
      send.mockImplementation(async (email: SentEmail) => {
        throw Object.assign(new Error(`Request failed: ${email.html}`), { request: email });
      });

      await forgotAndWait(unit.email);

      const token = tokenIn(linksIn(sentEmails()[0])[0]);
      expect(vi.mocked(console.error)).toHaveBeenCalled();
      expect(logged()).not.toContain(token);
      expect(logged()).not.toContain("reset-password");
    });

    it("on a deployment that cannot send email", async () => {
      const unit = await unitWithPassword();
      mail.client = null;

      await forgotAndWait(unit.email);

      expect(logged()).not.toContain("reset-password");
      expect(logged()).not.toMatch(/[0-9a-f]{64}/);
    });
  });
});

describe("the reset email", () => {
  it("says who it is from and how long the link lasts, and names nobody", async () => {
    const unit = await unitWithPassword({ label: "9Z", firstName: "Guillermina", lastName: "Featherstonehaugh", username: "guille_f" });

    await forgotAndWait(unit.email);

    const { from, html } = sentEmails()[0];
    expect(from).toBe("TENANTNET.NYC <notifications@tenantnet.nyc>");
    expect(html).toContain("expires in 1 hour");
    // The address was never verified: the email may reach a stranger, and tells them nothing.
    for (const detail of ["9Z", "Guillermina", "Featherstonehaugh", "guille_f", "Building"]) {
      expect(html).not.toContain(detail);
    }
  });

  it("builds the link on the site's own address and escapes it", async () => {
    const unit = await unitWithPassword();
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", 'https://tenantnet.test/"><b>x</b>');

    await forgotAndWait(unit.email);

    const { html } = sentEmails()[0];
    expect(html).toContain("https://tenantnet.test/&quot;&gt;&lt;b&gt;x&lt;/b&gt;/auth/reset-password#token=");
    expect(html).not.toContain("<b>x</b>");
  });
});

describe("POST /api/auth/reset-password", () => {
  it("sets the new password and signs nobody in", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });

    const response = await reset(token, NEW_PASSWORD);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, account: "unit" });
    expect(requestCookies.has(COOKIE_NAME)).toBe(false);
    expect(await prisma.session.count()).toBe(0);
    expect((await signInAsTenant(unit.username, PASSWORD)).status).toBe(401);
    expect((await signInAsTenant(unit.username, NEW_PASSWORD)).status).toBe(200);
  });

  it.each(["tenant_rep", "mgmt_rep", "system_admin"] as const)("sets a %s's new password", async (role) => {
    const admin = await adminWithPassword(role);
    const token = await createPasswordResetToken({ adminId: admin.id });

    const response = await reset(token, NEW_PASSWORD);

    expect(await response.json()).toEqual({ success: true, account: "admin" });
    const login = (password: string) => adminLogin(apiRequest("/api/auth/admin", { body: { email: admin.email, password } }));
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login(NEW_PASSWORD)).status).toBe(200);
  });

  it("works once", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });
    await reset(token, NEW_PASSWORD);

    const again = await reset(token, "a-third-password");
    const neverIssued = await reset("0".repeat(64), "a-third-password");

    expect(again.status).toBe(400);
    expect(await again.json()).toEqual(await neverIssued.json());
    expect(await bcrypt.compare(NEW_PASSWORD, await unitPassword(unit))).toBe(true);
    expect(await prisma.passwordResetToken.count()).toBe(0);
  });

  it("works for one of two requests that arrive together", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });

    const results = await Promise.all([resetPassword(token, "password-number-one"), resetPassword(token, "password-number-two")]);

    expect(results.filter((result) => result !== null)).toEqual(["unit"]);
    const winner = results[0] ? "password-number-one" : "password-number-two";
    expect(await bcrypt.compare(winner, await unitPassword(unit))).toBe(true);
  });

  it("stops working after an hour", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });
    await prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

    const response = await reset(token, NEW_PASSWORD);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(await (await reset("0".repeat(64), NEW_PASSWORD)).json());
    expect(await bcrypt.compare(PASSWORD, await unitPassword(unit))).toBe(true);
  });

  it.each([
    ["a token that was never issued", "f".repeat(64)],
    ["the stored hash instead of the token", "hash"],
    ["a token with a character changed", "changed"],
    ["a token in capitals", "capitals"],
    ["a short token", "abc123"],
    ["an empty token", ""],
    ["no token", undefined],
    ["a token that is not text", { token: "x" }],
  ])("refuses %s", async (_case, attempt) => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });
    const tries: Record<string, string> = {
      hash: sha256(token),
      changed: (token[0] === "0" ? "1" : "0") + token.slice(1),
      capitals: token.toUpperCase(),
    };

    const response = await reset(typeof attempt === "string" && attempt in tries ? tries[attempt] : attempt, NEW_PASSWORD);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "This reset link is invalid or has expired.", code: "invalid_link" });
    expect(await bcrypt.compare(PASSWORD, await unitPassword(unit))).toBe(true);
    // The real link is untouched by the failed attempt.
    expect(await prisma.passwordResetToken.count()).toBe(1);
    // Hashing is the slow part: a guess at a link does not get the server to do it.
    expect(vi.mocked(bcrypt.hash)).not.toHaveBeenCalled();
  });

  it.each([
    ["7 characters", "1234567"],
    ["129 characters", "p".repeat(129)],
    ["not text", 12345678],
    ["missing", undefined],
  ])("refuses a new password that is %s without using the link up", async (_case, password) => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });

    const response = await reset(token, password);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_password" });
    expect(await bcrypt.compare(PASSWORD, await unitPassword(unit))).toBe(true);
    expect((await reset(token, NEW_PASSWORD)).status).toBe(200);
  });

  it("ends every session of the account and its other links, and nobody else's", async () => {
    const unit = await unitWithPassword();
    const neighbour = await createUnit(unit.buildingId, { passwordHash: await passwordHashFor(PASSWORD) });
    const admin = await adminWithPassword("tenant_rep", { email: unit.email });
    await createUnitSession(unit.id, unit.buildingId);
    await createUnitSession(unit.id, unit.buildingId);
    const neighbourSession = await createUnitSession(neighbour.id, neighbour.buildingId);
    const adminSession = await createAdminSession(admin.id, admin.buildingId);
    const token = await createPasswordResetToken({ unitId: unit.id });
    const secondLink = await createPasswordResetToken({ unitId: unit.id });
    const neighbourLink = await createPasswordResetToken({ unitId: neighbour.id });
    const adminLink = await createPasswordResetToken({ adminId: admin.id });

    await reset(token, NEW_PASSWORD);

    const sessions = (await prisma.session.findMany()).map((session) => session.tokenHash);
    expect(sessions.sort()).toEqual([neighbourSession, adminSession].map(sessionTokenHash).sort());
    const links = (await prisma.passwordResetToken.findMany()).map((row) => row.tokenHash);
    expect(links.sort()).toEqual([sha256(neighbourLink), sha256(adminLink)].sort());
    expect((await reset(secondLink, "a-third-password")).status).toBe(400);
    expect(await bcrypt.compare(PASSWORD, await unitPassword(neighbour))).toBe(true);
    expect(await bcrypt.compare(PASSWORD, await adminPassword(admin))).toBe(true);
  });

  it("does the same for an admin: every session of theirs and their other links, and nobody else's", async () => {
    const admin = await adminWithPassword("tenant_rep");
    const colleague = await adminWithPassword("mgmt_rep");
    const unit = await unitWithPassword({ email: admin.email });
    await createAdminSession(admin.id, admin.buildingId);
    await createAdminSession(admin.id, admin.buildingId);
    const colleagueSession = await createAdminSession(colleague.id, colleague.buildingId);
    const unitSession = await createUnitSession(unit.id, unit.buildingId);
    const token = await createPasswordResetToken({ adminId: admin.id });
    const secondLink = await createPasswordResetToken({ adminId: admin.id });
    const colleagueLink = await createPasswordResetToken({ adminId: colleague.id });
    const unitLink = await createPasswordResetToken({ unitId: unit.id });

    await reset(token, NEW_PASSWORD);

    const sessions = (await prisma.session.findMany()).map((session) => session.tokenHash);
    expect(sessions.sort()).toEqual([colleagueSession, unitSession].map(sessionTokenHash).sort());
    const links = (await prisma.passwordResetToken.findMany()).map((row) => row.tokenHash);
    expect(links.sort()).toEqual([sha256(colleagueLink), sha256(unitLink)].sort());
    expect((await reset(secondLink, "a-third-password")).status).toBe(400);
    expect(await bcrypt.compare(NEW_PASSWORD, await adminPassword(admin))).toBe(true);
    expect(await bcrypt.compare(PASSWORD, await adminPassword(colleague))).toBe(true);
    expect(await bcrypt.compare(PASSWORD, await unitPassword(unit))).toBe(true);
  });

  it("stops working once the password has been changed in settings", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });
    await signInAsUnit(unit);
    await changeSettings(
      apiRequest("/api/settings", { method: "PATCH", body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } }),
    );
    signOut();

    const response = await reset(token, "what-the-link-would-set");

    expect(response.status).toBe(400);
    expect(await bcrypt.compare(NEW_PASSWORD, await unitPassword(unit))).toBe(true);
  });

  it("stops working once the unit's code has been rotated for the next tenant", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });
    await signInAsAdmin(await createAdmin("tenant_rep", unit.buildingId));
    await rotateQrCode(apiRequest(`/api/admin/units/${unit.id}/rotate`, { method: "POST" }), {
      params: Promise.resolve({ id: unit.id }),
    });
    signOut();

    const response = await reset(token, NEW_PASSWORD);

    expect(response.status).toBe(400);
    expect(await prisma.unit.findUnique({ where: { id: unit.id } })).toMatchObject({ isRegistered: false, passwordHash: null });
  });

  it("refuses the eleventh attempt from one address in fifteen minutes, even with a real link", async () => {
    const unit = await unitWithPassword();
    const token = await createPasswordResetToken({ unitId: unit.id });
    const ip = "203.0.113.60";
    for (let attempt = 0; attempt < 10; attempt++) await reset("f".repeat(64), NEW_PASSWORD, ip);

    const blocked = await reset(token, NEW_PASSWORD, ip);

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await reset(token, NEW_PASSWORD, "203.0.113.61")).status).toBe(200);
  });
});
