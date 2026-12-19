import { describe, expect, it } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import Home from "@/app/page";
import PostPage from "@/app/post/[id]/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { COOKIE_NAME } from "@/lib/constants";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { requestCookies } from "./helpers/cookies";
import { elementsNamed, redirectTo } from "./helpers/page";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Scanning a door code starts a session before anyone has registered. getSession() gives
// that unit no session (auth.test.ts), so every page treats it as signed out. A signed-out
// visitor goes to the landing page; this one has a registration to finish.

/** A building with a section and a post, and the pages a tenant opens, each ready to call. */
async function world() {
  const building = await createBuilding();
  const section = await createSection(building.id, { slug: "maintenance" });
  const post = await createPost(section, { unitId: (await createUnit(building.id)).id });
  const pages = {
    "/dashboard": () => DashboardPage(),
    "/section/[slug]": () => SectionFeedPage({ params: Promise.resolve({ slug: "maintenance" }), searchParams: Promise.resolve({}) }),
    "/post/[id]": () => PostPage({ params: Promise.resolve({ id: post.id }) }),
  };
  return { building, section, post, pages };
}

const PAGES = ["/dashboard", "/section/[slug]", "/post/[id]"] as const;

describe("a unit that has scanned its door code and not registered", () => {
  it.each(PAGES)("is sent from %s to the registration form", async (path) => {
    const { building, pages } = await world();
    await signInAsUnit(await createUnit(building.id, { isRegistered: false }));

    await expect(pages[path]()).rejects.toMatchObject(redirectTo("/register"));
  });

  it("is sent from the landing page to the registration form", async () => {
    const { building } = await world();
    await signInAsUnit(await createUnit(building.id, { isRegistered: false }));

    await expect(Home()).rejects.toMatchObject(redirectTo("/register"));
  });
});

describe("a visitor with no session", () => {
  it.each(PAGES)("is sent from %s to the landing page", async (path) => {
    const { pages } = await world();

    await expect(pages[path]()).rejects.toMatchObject(redirectTo("/"));
  });

  it.each(PAGES)("is sent from %s to the landing page when the cookie names no session", async (path) => {
    const { pages } = await world();
    requestCookies.set(COOKIE_NAME, "not-a-session-token");

    await expect(pages[path]()).rejects.toMatchObject(redirectTo("/"));
  });

  it("is shown the landing page", async () => {
    await world();

    expect(elementsNamed(await Home(), "BuildingSignupForm")).toHaveLength(1);
  });
});

describe("a visitor who is signed in", () => {
  it.each(PAGES)("is shown %s as a registered unit", async (path) => {
    const { building, pages } = await world();
    await signInAsUnit(await createUnit(building.id));

    await expect(pages[path]()).resolves.toBeTruthy();
  });

  it("is sent from the landing page to the dashboard as a registered unit, a tenant rep or a management rep", async () => {
    const { building } = await world();

    await signInAsUnit(await createUnit(building.id));
    await expect(Home()).rejects.toMatchObject(redirectTo("/dashboard"));
    for (const role of ["tenant_rep", "mgmt_rep"] as const) {
      await signInAsAdmin(await createAdmin(role, building.id));
      await expect(Home()).rejects.toMatchObject(redirectTo("/dashboard"));
    }
  });

  it("is sent from the landing page to the system pages as a system admin", async () => {
    await signInAsAdmin(await createAdmin("system_admin", null));

    await expect(Home()).rejects.toMatchObject(redirectTo("/admin/system"));
  });
});
