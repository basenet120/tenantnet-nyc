import { globSync, readFileSync, readdirSync } from "node:fs";
import { getRewrittenUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GET as myBuildings } from "@/app/api/admin/buildings/route";
import { POST as signOutRoute } from "@/app/api/auth/logout/route";
import { POST as ask } from "@/app/api/messages/route";
import { GET as readSettings, PATCH as saveSettings } from "@/app/api/settings/route";
import DashboardPage from "@/app/dashboard/page";
import MessagesPage, { generateMetadata } from "@/app/messages/page";
import AdminNav, { adminNavItems } from "@/components/admin-nav";
import { footerLinks } from "@/components/app-footer";
import { buildBreadcrumb } from "@/components/breadcrumb";
import { systemNavItems } from "@/components/system-admin-nav";
import { appStrings } from "@/i18n/strings";
import { getSession, type SessionData } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { MESSAGES_API, MESSAGES_PATH } from "@/lib/message-limits";
import { mayMessage, messageTag, messageTags } from "@/lib/messages";
import { PERMISSIONS, accessOf, permissionsFor, type Permission } from "@/lib/permissions";
import { ACCESS_UNTIL_READ } from "@/lib/use-admin-context";
import { config, proxy } from "@/proxy";
import nextConfig from "../next.config";
import { cheapPasswordHashing, passwordHashFor } from "./helpers/accounts";
import { auditEntries } from "./helpers/audit-log";
import { requestCookies } from "./helpers/cookies";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createRole, createUnit, giveRole } from "./helpers/factories";
import { PASSWORD, acceptAll, browserOfAdmin, browserOfUnit, createHousehold, createRep, pageOfAdmin, refusalOf } from "./helpers/messages";
import { NOT_FOUND, elementsNamed, pageText, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

// Every kind of visitor on the messages page, on the route it asks and on the proxy before
// both, and every place where somebody they do not exist for could come across a sign of them.
// That the whole answer is then the one of an address that leads nowhere, byte for byte, was
// looked at in the production build: the pull request of phase B14 has the table.

cheapPasswordHashing();

// Drawn, a <Link> of Next.js is an <a> like any other. Here it can be told apart.
vi.mock("next/link", () => ({ default: (props: ComponentProps<"a">) => createElement("a", { ...props, "data-soft": "" } as ComponentProps<"a">) }));

type Session = NonNullable<SessionData>;

/** Signs in as each kind of visitor, in a building where two households and a rep write to each other. */
async function visitors() {
  const building = await createBuilding();
  const passwordHash = await passwordHashFor(PASSWORD);
  const [unit, neighbor] = [await createHousehold(building.id, { label: "3A", username: "unit_3a" }), await createHousehold(building.id, { label: "5B" })];
  const rep = await createRep(building.id);
  const [a, b, r] = [await browserOfUnit(unit), await browserOfUnit(neighbor), await browserOfAdmin(rep)];
  await a.send(b.account(), "Hello");
  await acceptAll(b, a);
  await a.send(r.account(), "Hello");

  const unregistered = await createUnit(building.id, { label: "7C", isRegistered: false });
  const mgmt = await createAdmin("mgmt_rep", building.id, { passwordHash });
  const system = await createAdmin("system_admin", null, { passwordHash });
  const withRole = async (role: Parameters<typeof createRole>[0]) => createAdminWithRole(await createRole(role), building.id, { passwordHash });
  const organizer = await withRole({ permissions: ["messages"] });
  const others = await withRole({ permissions: permissionsFor("tenant").filter((permission) => permission !== "messages") });
  const nothing = await withRole({ permissions: [] });
  const manager = await withRole({ side: "management" });
  return {
    building,
    a,
    b,
    signIn: {
      nobody: async () => signOut(),
      unregistered: () => signInAsUnit(unregistered),
      unit: () => signInAsUnit(unit),
      rep: () => signInAsAdmin(rep),
      organizer: () => signInAsAdmin(organizer),
      others: () => signInAsAdmin(others),
      nothing: () => signInAsAdmin(nothing),
      mgmt: () => signInAsAdmin(mgmt),
      manager: () => signInAsAdmin(manager),
      system: () => signInAsAdmin(system, null),
      entered: () => signInAsAdmin(system, building.id),
    },
  };
}

type Visitor = keyof Awaited<ReturnType<typeof visitors>>["signIn"];

const TAKES_PART: [string, Visitor][] = [
  ["a unit", "unit"],
  ["the tenant rep", "rep"],
  ["a defined role on the tenant side that holds messages and nothing else", "organizer"],
];
const TAKES_NO_PART: [string, Visitor][] = [
  ["a management rep", "mgmt"],
  ["a defined role on the management side", "manager"],
  ["a system admin in no building", "system"],
  ["a system admin who has entered the building", "entered"],
  ["a role on the tenant side that holds everything else", "others"],
  ["a role on the tenant side that holds nothing", "nothing"],
];
const SIGNED_OUT: [string, Visitor, string][] = [
  ["nobody", "nobody", "/"],
  ["a unit that has not registered yet", "unregistered", "/register"],
];

const requestFor = (path: string) => new NextRequest(new URL(path, "http://localhost:3000"), { headers: { cookie: `${COOKIE_NAME}=${requestCookies.get(COOKIE_NAME)?.value ?? ""}` } });
/** What proxy() puts on the request it hands on. */
const handedOn = (response: Response, header: string) => response.headers.get(`x-middleware-request-${header}`);
const titleOf = async () => JSON.stringify(await generateMetadata());

describe("somebody who takes part in messages", () => {
  it.each(TAKES_PART)("%s: the page is drawn, and the route answers", async (_, who) => {
    const { signIn } = await visitors();
    await signIn[who]();
    const session = (await getSession())!;

    const page = await MessagesPage();
    expect(elementsNamed(page, "Messages")).toEqual([{ tag: await messageTag(session), household: who === "unit", username: session.type === "unit" ? "unit_3a" : session.email }]);
    expect(await titleOf()).toContain(appStrings.messages_title);
    expect((await ask(apiRequest(MESSAGES_API, { body: {} }))).status).toBe(409); // no tag

    // The server says nothing of what is there: a session is not enough to be told.
    const text = pageText(page);
    for (const id of [...(await prisma.messageAccount.findMany()), ...(await prisma.messageBrowser.findMany()), ...(await prisma.sealedMessage.findMany())].map((row) => row.id)) expect(text).not.toContain(id);
  });

  it.each(TAKES_PART)("%s: finds the way there", async (_, who) => {
    const { signIn } = await visitors();
    await signIn[who]();
    const access = accessOf((await getSession())!);

    expect(elementsNamed(await DashboardPage(), "a").map(({ href }) => href)).toContain(MESSAGES_PATH);
    expect(buildBreadcrumb(MESSAGES_PATH, (key: string) => key, access).at(-1)).toEqual({ label: "messages_title", href: MESSAGES_PATH });
    if (who !== "unit") expect(adminNavItems(access).map(({ href }) => href)).toContain(MESSAGES_PATH);
    expect(((await (await readSettings()).json()) as { messageTags: string[] }).messageTags).toHaveLength(1);
  });
});

describe("somebody who does not", () => {
  it.each(TAKES_NO_PART)("%s: there is no such page and no such route, whatever is asked", async (_, who) => {
    const { signIn, a, b } = await visitors();
    await signIn[who]();
    const before = await everyRow();

    await expect(MessagesPage()).rejects.toMatchObject(NOT_FOUND);
    expect(await titleOf()).toBe(JSON.stringify({ title: appStrings.not_found_title }));
    const { secret } = a.kept()!;
    for (const body of [undefined, {}, { action: "look" }, { action: "look", tag: a.tag, secret, with: b.account() }, { action: "add", tag: a.tag, password: PASSWORD, key: "x", secret }, { action: "remove", tag: a.tag, secret, browser: "all" }]) {
      await expect(ask(apiRequest(MESSAGES_API, { method: "POST", body })), JSON.stringify(body)).rejects.toMatchObject(NOT_FOUND);
    }
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it.each(TAKES_NO_PART)("%s: is answered before either is reached, with an address that leads nowhere", async (_, who) => {
    const { signIn } = await visitors();
    await signIn[who]();

    for (const path of [MESSAGES_PATH, MESSAGES_API]) {
      const response = await proxy(requestFor(path));
      expect(handedOn(response, "x-leads-nowhere")).toBe("1");
      // Nothing on the answer says so, and no policy that other addresses do not have.
      expect([...response.headers.keys()].filter((name) => !name.startsWith("x-middleware-"))).toEqual([]);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  it.each(TAKES_NO_PART)("%s: comes across no sign of them", async (_, who) => {
    const { signIn } = await visitors();
    await signIn[who]();
    const session = (await getSession())!;
    const access = accessOf(session);

    expect(await messageTags(session)).toEqual([]);
    const settings = await (await readSettings()).text();
    expect(settings).not.toMatch(/message/i);
    expect(await (await myBuildings()).text()).not.toMatch(/message/i);
    expect([...adminNavItems(access), ...systemNavItems(access)].map(({ href }) => href)).not.toContain(MESSAGES_PATH);
    for (const path of ["/dashboard", "/admin", "/admin/system"]) expect(footerLinks(path, access, (key) => key).map(({ href }) => href)).not.toContain(MESSAGES_PATH);
    // The trail over the 404 is the one over any address that leads nowhere.
    const trail = (path: string) => JSON.stringify(buildBreadcrumb(path, (key: string) => key, access)).replaceAll(path.slice(1), "…");
    expect(trail(MESSAGES_PATH)).toBe(trail("/nonsense"));
    if (session.buildingId) {
      const dashboard = await DashboardPage();
      expect(elementsNamed(dashboard, "a").map(({ href }) => href)).not.toContain(MESSAGES_PATH);
      expect(pageText(dashboard)).not.toContain("messages");
    }
  });

  it("a role on the management side that carries the permission all the same takes no part", async () => {
    const { building } = await visitors();
    const carrying = { type: "admin", adminId: "x", email: "x@example.test", role: "Manager", buildingId: building.id, name: "", side: "management", permissions: Object.keys(PERMISSIONS) as Permission[] } as Session;

    expect(mayMessage(carrying)).toBe(false);
    expect(await messageTags(carrying)).toEqual([]);
    expect(permissionsFor("management")).not.toContain("messages");
  });
});

describe("somebody who is not signed in", () => {
  it.each(SIGNED_OUT)("%s: is sent where every page sends them, and told no more by the route than by others", async (_, who, path) => {
    const { signIn } = await visitors();
    await signIn[who]();

    await expect(MessagesPage()).rejects.toMatchObject(redirectTo(path));
    expect(await titleOf()).toBe(JSON.stringify({ title: appStrings.not_found_title }));
    const response = await ask(apiRequest(MESSAGES_API, { body: { action: "look" } }));
    expect([response.status, await response.json()]).toEqual([401, { error: "Unauthorized", reason: "session" }]);
    expect(handedOn(await proxy(requestFor(MESSAGES_PATH)), "x-leads-nowhere")).toBeNull();
    expect(buildBreadcrumb(MESSAGES_PATH, (key: string) => key, null)).toEqual(buildBreadcrumb("/nonsense", (key: string) => key, null).map((segment) => JSON.parse(JSON.stringify(segment).replaceAll("nonsense", "messages")) as typeof segment));
  });
});

describe("the frame of a page that is sent before it knows who is looking", () => {
  it("has no link to the messages", () => {
    expect([...adminNavItems(ACCESS_UNTIL_READ), ...systemNavItems(ACCESS_UNTIL_READ)].map(({ href }) => href)).not.toContain(MESSAGES_PATH);
  });
});

describe("the policy of the page", () => {
  const policyFor = async (path: string) => proxy(requestFor(path));

  it("is on the page of whoever takes part, on the request and on the answer, with a new nonce each time", async () => {
    const { signIn } = await visitors();
    await signIn.unit();
    const [first, second] = [await policyFor(MESSAGES_PATH), await policyFor(MESSAGES_PATH)];
    const policy = first.headers.get("Content-Security-Policy")!;

    expect(handedOn(first, "content-security-policy")).toBe(policy);
    expect(second.headers.get("Content-Security-Policy")).not.toBe(policy);
    const nonce = /'nonce-([^']+)'/.exec(policy)![1];
    expect(Buffer.from(nonce, "base64")).toHaveLength(16);
    expect(policy.replace(nonce, "N").split("; ")).toEqual([
      "default-src 'none'",
      "script-src 'nonce-N' 'strict-dynamic'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ]);
  });

  it("is on no other address: the rest of the site has the policy it had", async () => {
    const { signIn } = await visitors();
    await signIn.unit();

    expect(config.matcher).toEqual(expect.arrayContaining([MESSAGES_PATH, MESSAGES_API]));
    for (const path of config.matcher.filter((path) => path !== MESSAGES_PATH)) {
      const response = await policyFor(path);
      expect([response.headers.get("Content-Security-Policy"), handedOn(response, "content-security-policy")], path).toEqual([null, null]);
    }
  });

  it("goes with a whole page: nothing in the app leads there or away without loading one", () => {
    const files = globSync("src/**/*.{ts,tsx}").filter((path) => !path.startsWith("src/generated/")).map((path) => ({ path, text: readFileSync(path, "utf8") }));
    // The address is written once, and read by its name everywhere else. The proxy and the configuration need it written out.
    expect(files.filter(({ text }) => /["'`]\/messages\b/.test(text)).map(({ path }) => path).sort()).toEqual(["src/lib/message-limits.ts", "src/proxy.ts"]);
    const soft = files.filter(({ text }) => /<Link[^>]*MESSAGES_PATH|(push|replace|prefetch)\(\s*MESSAGES_PATH/.test(text)).map(({ path }) => path);
    expect(soft).toEqual([]);
    const named = files.filter(({ text }) => text.includes("MESSAGES_PATH")).map(({ path }) => path).sort();
    expect(named).toEqual(["src/app/dashboard/page.tsx", "src/components/admin-nav.tsx", "src/components/breadcrumb.tsx", "src/lib/email.ts", "src/lib/message-limits.ts"]);
  });

  it("goes with a whole page from the admin navigation as well, whose other links load none", async () => {
    const { signIn } = await visitors();
    await signIn.rep();
    const drawn = renderToStaticMarkup(createElement(AdminNav, { current: "/admin", access: accessOf(await getSession()) }));

    const whole = [...drawn.matchAll(/<a [^>]*>/g)].map(([link]) => link).filter((link) => !link.includes("data-soft"));
    expect(whole).toEqual([expect.stringContaining(`href="${MESSAGES_PATH}"`)]);
  });
});

describe("the address that leads nowhere", () => {
  it("is where a marked request for either address goes, and there is nothing there", async () => {
    for (const path of [MESSAGES_PATH, MESSAGES_API]) {
      const url = `http://localhost:3000${path}`;
      expect(getRewrittenUrl(await unstable_getResponseFromNextConfig({ url, nextConfig, headers: { "x-leads-nowhere": "1" } }))).toBe(`http://localhost:3000/leads-nowhere${path}`);
      expect(getRewrittenUrl(await unstable_getResponseFromNextConfig({ url, nextConfig }))).toBeNull();
    }
    expect([...readdirSync("src/app"), ...readdirSync("public")].filter((name) => /^(leads-nowhere|\[|\()/.test(name))).toEqual([]);
  });
});

describe("what somebody on the management side does elsewhere", () => {
  it("is answered as before when it names what is for messages: a sign-out and a new password", async () => {
    const { signIn, a } = await visitors();
    const { secret } = a.kept()!;
    const answers = async (body: object) => {
      await signIn.mgmt();
      const changed = await saveSettings(apiRequest("/api/settings", { method: "PATCH", body: { currentPassword: PASSWORD, newPassword: PASSWORD, ...body } }));
      const left = await signOutRoute(apiRequest("/api/auth/logout", { body }));
      return [changed.status, await changed.json(), left.status, await left.json()];
    };
    const plain = await answers({});

    expect(await answers({ messageSecrets: [secret] })).toEqual(plain);
    expect(JSON.stringify(plain)).not.toMatch(/message/i);
    expect(await refusalOf(a.look())).toBeNull();
  });

  it("has no page of its own to write with, in a building where the same account is a tenant rep elsewhere", async () => {
    const [one, two] = [await createBuilding(), await createBuilding()];
    const admin = await createRep(one.id);
    await giveRole(admin, two.id, "mgmt_rep");
    await browserOfAdmin(admin);
    const there = await pageOfAdmin({ id: admin.id, buildingId: two.id });

    expect(there.tag).toBe("no tag");
    await expect(MessagesPage()).rejects.toMatchObject(NOT_FOUND);
    expect(handedOn(await proxy(requestFor(MESSAGES_PATH)), "x-leads-nowhere")).toBe("1");
    expect(await (await readSettings()).text()).not.toMatch(/message/i);
  });
});

describe("the admin log", () => {
  it("has no word of messages, whatever is done with them", async () => {
    const { a, b } = await visitors();
    await a.email(true);
    await b.block(a.account(), true);
    await a.deleteConversation(b.account());
    await b.block(a.account(), false);
    await a.remove("all");

    expect(await auditEntries()).toEqual([]);
    expect(Object.keys(appStrings).filter((key) => /^audit_(kind|detail)_.*message/.test(key))).toEqual([]);
  });
});
