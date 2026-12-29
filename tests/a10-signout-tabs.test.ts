import { globSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as doorCode } from "@/app/auth/[token]/route";
import RootLayout from "@/app/layout";
import MessagesPage from "@/app/messages/page";
import SettingsLayout from "@/app/settings/layout";
import { accountTag } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { isPublicPage, leaveOnSignOut } from "@/lib/leave-on-sign-out";
import { clearTranslationCacheInEveryTab, onOtherAccountElsewhere, onSignOutElsewhere, tellAccount } from "@/lib/translation-cache";
import { requestCookies } from "./helpers/cookies";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { elementsNamed, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

vi.mock("next/font/google", () => ({ DM_Sans: () => ({ variable: "" }), Archivo_Black: () => ({ variable: "" }) }));

// What an open tab does once somebody signed out in another one, or signed in to another
// account. There is no browser here: a tab is its address, whether its body is hidden, and what
// was asked of the browser. The rest was tried by hand, see the pull request.

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

/** The one tab of the test, open at `pathname` and drawn for `account`. */
function openTab(pathname: string, account: string | null, { ownRules = false } = {}) {
  const did: string[] = [];
  const body = { hidden: false };
  const page = new EventTarget();
  const location = { pathname, replace: (to: string) => did.push(`goes to ${to}`), reload: () => did.push("loads again") };
  vi.stubGlobal("window", Object.assign(page, { location }));
  vi.stubGlobal("document", { body, querySelector: (asked: string) => (ownRules && asked === "[data-leaves-by-itself]" ? {} : null) });
  const stop = leaveOnSignOut(account, () => did.push("is drawn again"));
  stops.push(stop);
  return {
    did,
    body,
    location,
    stop,
    left: () => page.dispatchEvent(new Event("pagehide")),
    shown: (persisted: boolean) => page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })),
  };
}

/** Another tab of the same browser, of which the test looks at nothing: it only speaks. */
const openTabBeside = (pathname: string, account: string | null) => {
  const mine = { window: globalThis.window, document: globalThis.document };
  openTab(pathname, account).stop();
  vi.stubGlobal("window", mine.window);
  vi.stubGlobal("document", mine.document);
};

const signOutElsewhere = () => clearTranslationCacheInEveryTab({ length: 0, key: () => null, removeItem: () => {} });

/** Waits until everything said so far has reached every tab. What it says itself, a tab drawn for "a" does not mind. */
async function heard() {
  let arrived = false;
  const stop = onOtherAccountElsewhere("the test", () => (arrived = true));
  tellAccount("a");
  await vi.waitFor(() => expect(arrived).toBe(true));
  stop();
}

const PUBLIC = ["/", "/login", "/admin/login", "/auth/forgot-password", "/auth/invalid", "/auth/reset-password", "/building/[slug]"];
const everyPage = globSync("src/app/**/page.tsx").map((file) => file.slice("src/app".length, -"/page.tsx".length) || "/");

describe("which pages are left", () => {
  it("is every page there is but the public ones", () => {
    expect(everyPage.length).toBeGreaterThan(30);
    expect(everyPage.filter(isPublicPage).sort()).toEqual([...PUBLIC].sort());
  });

  it("is an address that leads nowhere as well", () => {
    expect(["/messages", "/made-up", "/building", "/loginx", "/admin/login/x"].filter(isPublicPage)).toEqual([]);
  });
});

describe("a tab, when somebody signs out in another one", () => {
  it.each(["/post/1", "/settings", "/reports", "/send-report", "/register", "/made-up"])("hides %s and goes where the site sends whoever is signed in now", async (path) => {
    const tab = openTab(path, "a");
    signOutElsewhere();
    await vi.waitFor(() => expect(tab.did).toEqual(["goes to /dashboard"]));
    expect(tab.body.hidden).toBe(true);
  });

  it.each(["/admin", "/admin/units", "/admin/system/roles"])("hides %s and goes to the admins' side", async (path) => {
    const tab = openTab(path, "a");
    signOutElsewhere();
    await vi.waitFor(() => expect(tab.did).toEqual(["goes to /admin"]));
    expect(tab.body.hidden).toBe(true);
  });

  it.each(PUBLIC)("stays at %s, and forgets the pages before it", async (path) => {
    const tab = openTab(path, "a");
    signOutElsewhere();
    await vi.waitFor(() => expect(tab.did).toEqual(["is drawn again"]));
    expect(tab.body.hidden).toBe(false);
  });

  it("asks where it is when it hears of it, not where it was opened", async () => {
    const tab = openTab("/login", null);
    tab.location.pathname = "/post/1";
    signOutElsewhere();
    await vi.waitFor(() => expect(tab.did).toEqual(["goes to /dashboard"]));
  });

  it("does nothing any more once it has stopped listening", async () => {
    const tab = openTab("/post/1", "a");
    tab.stop();
    signOutElsewhere();
    await heard();
    tab.left();
    tab.shown(true);
    expect(tab.did).toEqual([]);
    expect(tab.body.hidden).toBe(false);
  });
});

describe("a tab, when another one says who is signed in", () => {
  it("leaves if it is somebody else", async () => {
    const tab = openTab("/post/1", "a");
    tellAccount("b");
    await vi.waitFor(() => expect(tab.did).toEqual(["goes to /dashboard"]));
    expect(tab.body.hidden).toBe(true);
  });

  it("stays if it is the same account, and if it was drawn for nobody", async () => {
    const same = openTab("/post/1", "a");
    tellAccount("a");
    await heard();
    expect(same.did).toEqual([]);
    same.stop();

    const nobody = openTab("/", null);
    tellAccount("b");
    await heard();
    expect(nobody.did).toEqual([]);
  });

  it("says for whom it was drawn itself, and that nobody is signed in if it was drawn for nobody", async () => {
    const said: string[] = [];
    stops.push(onOtherAccountElsewhere("the test", () => said.push("another account")));
    stops.push(onSignOutElsewhere(() => said.push("nobody")));
    openTab("/", null);
    await vi.waitFor(() => expect(said).toEqual(["nobody"]));
    openTab("/dashboard", "a");
    await vi.waitFor(() => expect(said).toEqual(["nobody", "another account"]));
  });

  it("leaves when a page is loaded in the browser with nobody signed in: it did not hear of the sign-out, or its session ended some other way", async () => {
    const late = openTab("/post/1", "a");
    openTabBeside("/", null);
    await vi.waitFor(() => expect(late.did).toEqual(["goes to /dashboard"]));
    expect(late.body.hidden).toBe(true);
  });

  it("does not hear itself say that nobody is signed in: an address that leads nowhere stays where it is", async () => {
    const tab = openTab("/made-up", null);
    await heard();
    expect(tab.did).toEqual([]);
    expect(tab.body.hidden).toBe(false);
  });

  it("goes on without a way for tabs to tell each other anything", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const tab = openTab("/post/1", "a");
    tab.left();
    expect(tab.body.hidden).toBe(true);
  });

  // The page of messages listens for a sign-out only, as it did before there was anything else to hear.
  it("is not taken for a sign-out", async () => {
    let signedOut = 0;
    stops.push(onSignOutElsewhere(() => signedOut++));
    tellAccount("b");
    await heard();
    expect(signedOut).toBe(0);
    signOutElsewhere();
    await vi.waitFor(() => expect(signedOut).toBe(1));
  });
});

describe("a page that a browser kept for its back button", () => {
  it("is hidden as it is left, and asked for again when it comes back", () => {
    const tab = openTab("/post/1", "a");
    tab.left();
    expect(tab.body.hidden).toBe(true);
    tab.shown(true);
    expect(tab.did).toEqual(["loads again"]);
  });

  it("is let be when it was loaded and not kept", () => {
    const tab = openTab("/post/1", "a");
    tab.shown(false);
    expect(tab.did).toEqual([]);
    expect(tab.body.hidden).toBe(false);
  });

  it("stays in sight if it is public, and forgets the pages before it", () => {
    const tab = openTab("/building/a-house", "a");
    tab.left();
    expect(tab.body.hidden).toBe(false);
    tab.shown(true);
    expect(tab.did).toEqual(["is drawn again"]);
  });
});

describe("the page of private messages", () => {
  it("is left alone: it leaves by its own rules", async () => {
    const tab = openTab("/messages", "a", { ownRules: true });
    signOutElsewhere();
    tellAccount("b");
    await heard();
    tab.left();
    tab.shown(true);
    expect(tab.did).toEqual([]);
    expect(tab.body.hidden).toBe(false);
  });

  // For a management rep that address leads nowhere. A tab there must do what one at any made-up address does.
  it("is known by what it draws, not by its address", async () => {
    const tab = openTab("/messages", "a");
    signOutElsewhere();
    await vi.waitFor(() => expect(tab.did).toEqual(["goes to /dashboard"]));

    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id));
    expect(elementsNamed(await MessagesPage(), "div").filter((div) => "data-leaves-by-itself" in div)).toHaveLength(1);
    expect(readFileSync("src/lib/leave-on-sign-out.ts", "utf8")).not.toMatch(/["'`]\/messages/);
  });
});

describe("whom a page was drawn for", () => {
  const told = async () => elementsNamed(await RootLayout({ children: null }), "LeaveOnSignOut").map(({ account }) => account);

  it("is told on every page, as a code that is the same for every session of an account and for no other account", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const rep = await createAdmin("tenant_rep", building.id);
    expect(await told()).toEqual([null]);

    await signInAsUnit(unit);
    const [asUnit] = await told();
    expect(asUnit).toMatch(/^[\w-]{43}$/);
    await signInAsUnit(unit);
    expect(await told()).toEqual([asUnit]);

    await signInAsUnit(await createUnit(building.id));
    expect(await told()).not.toEqual([asUnit]);
    await signInAsAdmin(rep);
    expect(await told()).not.toEqual([asUnit]);
    signOut();
    expect(await told()).toEqual([null]);
  });

  it("is another account once the unit's door code was rotated", async () => {
    const unit = await createUnit((await createBuilding()).id);
    await signInAsUnit(unit);
    const before = await accountTag();
    await prisma.unit.update({ where: { id: unit.id }, data: { qrTokenCreatedAt: new Date(unit.qrTokenCreatedAt.getTime() + 1000) } });
    expect(await accountTag()).not.toBe(before);
  });

  // No button signs anybody in here: the site redirects, and the page it leads to is what says so.
  it("is the unit whose door code was scanned, before anyone has registered it", async () => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    const rep = await accountTag();

    const unit = await createUnit(building.id, { isRegistered: false });
    const response = await doorCode(apiRequest(`/auth/${unit.qrToken}`) as never, { params: Promise.resolve({ token: unit.qrToken }) });
    requestCookies.set(COOKIE_NAME, response.cookies.get(COOKIE_NAME)!.value);
    const scanned = await accountTag();
    expect(scanned).not.toBeNull();
    expect(scanned).not.toBe(rep);
  });
});

describe("the settings, asked for after signing out", () => {
  beforeEach(signOut);

  it("lead to the start page", async () => {
    await expect(SettingsLayout({ children: null })).rejects.toMatchObject(redirectTo("/"));
  });

  it("lead a scanned door code to its registration", async () => {
    await signInAsUnit(await createUnit((await createBuilding()).id, { isRegistered: false }));
    await expect(SettingsLayout({ children: null })).rejects.toMatchObject(redirectTo("/register"));
  });

  it("are drawn for whoever is signed in", async () => {
    await signInAsUnit(await createUnit((await createBuilding()).id));
    expect(await SettingsLayout({ children: "the page" })).toBe("the page");
  });
});

describe("the button that signs out", () => {
  it("tells the other tabs, and leaves the page as they do", () => {
    const source = readFileSync("src/app/settings/page.tsx", "utf8");
    expect(source.match(/api\/auth\/logout[\s\S]*?clearTranslationCacheInEveryTab\(window\.sessionStorage\)[\s\S]*?\n +leave\(\);/)).not.toBeNull();
  });
});
