import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import BuildingDetailPage from "@/app/admin/system/buildings/[buildingId]/page";
import BuildingsListPage from "@/app/admin/system/buildings/page";
import SystemDashboardPage from "@/app/admin/system/page";
import { POST as addComment } from "@/app/api/comments/route";
import { GET as listPosts } from "@/app/api/admin/posts/route";
import { PATCH as moderatePost } from "@/app/api/admin/posts/[id]/moderate/route";
import { GET as systemStats } from "@/app/api/admin/system/stats/route";
import { POST as switchBuilding } from "@/app/api/admin/system/switch-building/route";
import { GET as listUnits } from "@/app/api/admin/units/route";
import { POST as rotate } from "@/app/api/admin/units/[id]/rotate/route";
import PostPage from "@/app/post/[id]/page";
import { getSession } from "@/lib/auth";
import { canViewPost, countedInEveryBuilding, postVisibilityWhere } from "@/lib/post-filters";
import { prisma } from "@/lib/db";
import { auditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createComment, createPost, createSection, createUnit } from "./helpers/factories";
import { NOT_FOUND, pageText, postRowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin } from "./helpers/session";
import { adminViewer } from "./helpers/viewers";

// Entering a building is recorded in its admin log, where its tenants read it: a system admin
// can open every post there. So nothing of a building may reach a system admin who has
// entered none: not its units and their door codes, not a post, not a comment, by a list or
// by an id. Only what the system pages count is left.

const DOOR_CODE = "door-code-of-1a";

async function scene() {
  const building = await createBuilding({ name: "Quiet House" });
  const unit = await createUnit(building.id, { label: "1A", qrToken: DOOR_CODE });
  const section = await createSection(building.id, { name: "Leaks" });
  const open = await createPost(section, { unitId: unit.id, title: "Hallway light is out" });
  const forTheRep = await createPost(section, { unitId: unit.id, title: "Rent strike, for the rep", visibility: "admin_only" });
  const comment = await createComment(open.id, { unitId: unit.id, body: "It flickers too" });
  const system = await createAdmin("system_admin", null);
  return { building, unit, section, open, forTheRep, comment, system };
}

let s: Awaited<ReturnType<typeof scene>>;
beforeEach(async () => {
  s = await scene();
  await signInAsAdmin(s.system);
});

const TITLES = ["Hallway light is out", "Rent strike, for the rep"];
const postPage = (id: string) => PostPage({ params: Promise.resolve({ id }) });
const buildingPage = (buildingId: string) => BuildingDetailPage({ params: Promise.resolve({ buildingId }) });
const enter = (buildingId: string | null) => switchBuilding(apiRequest("/api/admin/system/switch-building", { body: { buildingId } }));

describe("a system admin who has entered no building", () => {
  it("is in no building", async () => {
    expect(await getSession()).toMatchObject({ type: "admin", buildingId: null });
  });

  it("is given no units and no door codes", async () => {
    const response = await listUnits();

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).not.toContain(DOOR_CODE);
    expect(body).not.toContain(s.unit.id);
  });

  it("is shown no post by the rule, whatever the post's level", async () => {
    const session = await getSession();
    if (session?.type !== "admin") throw new Error("not an admin");

    expect(await prisma.post.findMany({ where: postVisibilityWhere(session) })).toEqual([]);
    expect(await canViewPost(session, s.open.id)).toBe(false);
    expect(await canViewPost(session, s.forTheRep.id)).toBe(false);
  });

  it("cannot open a post by its id, and no row of one is read", async () => {
    for (const post of [s.open, s.forTheRep]) {
      await expect(postPage(post.id)).rejects.toMatchObject(NOT_FOUND);
      const read = await postRowsReadBy(() => postPage(post.id).catch(() => null));
      expect(read).not.toContain(post.title);
    }
  });

  it("is listed no post, and cannot comment on, moderate or delete one", async () => {
    expect(await (await listPosts()).json()).toEqual([]);
    const before = await everyRow();

    const answers = [
      await addComment(apiRequest("/api/comments", { body: { postId: s.open.id, content: "From outside" } })),
      await moderatePost(apiRequest(`/api/admin/posts/${s.open.id}/moderate`, { method: "PATCH", body: { action: "pin" } }), { params: Promise.resolve({ id: s.open.id }) }),
      await moderatePost(apiRequest(`/api/admin/posts/${s.open.id}/moderate`, { method: "PATCH", body: { action: "delete" } }), { params: Promise.resolve({ id: s.open.id }) }),
    ];

    expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404]);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("cannot rotate a door code, which would hand it the new one", async () => {
    const before = await everyRow();

    const response = await rotate(apiRequest(`/api/admin/units/${s.unit.id}/rotate`, { method: "POST" }), { params: Promise.resolve({ id: s.unit.id }) });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Unit not found" });
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("is shown no post on a building's system page, and none is read for it", async () => {
    const text = pageText(await buildingPage(s.building.id));
    const read = await postRowsReadBy(() => buildingPage(s.building.id));

    for (const title of TITLES) {
      expect(text).not.toContain(title);
      expect(read).not.toContain(title);
    }
    expect(text).toContain("Enter the building to read its posts");
  });

  it("is still told how many posts there are, on the system pages", async () => {
    // (pageText reads class names as well: they stand between a number and its label.)
    expect(/ (\d+) text-xs \S+ uppercase Posts /.exec(pageText(await buildingPage(s.building.id)))?.[1]).toBe("2");
    expect(pageText(await BuildingsListPage())).toMatch(/\bPosts: 2\b/);
    expect(/ Total Posts mt-1 font-display text-3xl text-offwhite (\d+) /.exec(pageText(await SystemDashboardPage()))?.[1]).toBe("2");
    expect(await (await systemStats()).json()).toMatchObject({ posts: 2 });
  });
});

describe("once it has entered the building, which the building's log records", () => {
  beforeEach(async () => {
    expect((await enter(s.building.id)).status).toBe(200);
  });

  it("is given what it was refused outside", async () => {
    expect((await auditEntries()).map((entry) => [entry.kind, entry.buildingId])).toEqual([["building_entered", s.building.id]]);

    const units = await listUnits();
    expect(units.status).toBe(200);
    expect(await units.json()).toMatchObject([{ id: s.unit.id, qrToken: DOOR_CODE }]);
    expect(pageText(await postPage(s.forTheRep.id))).toContain("Rent strike, for the rep");
    expect(((await (await listPosts()).json()) as { title: string }[]).map((post) => post.title).sort()).toEqual(TITLES);
    const text = pageText(await buildingPage(s.building.id));
    for (const title of TITLES) expect(text).toContain(title);
  });

  it("is shown no post of another building on that building's system page", async () => {
    const other = await createBuilding({ name: "Next Door" });
    const there = await createPost(await createSection(other.id), { title: "Next door's boiler" });

    const text = pageText(await buildingPage(other.id));

    expect(text).not.toContain(there.title);
    expect(await postRowsReadBy(() => buildingPage(other.id))).not.toContain(there.title);
    await expect(postPage(there.id)).rejects.toMatchObject(NOT_FOUND);
  });

  it("is refused again once it has left", async () => {
    expect((await enter(null)).status).toBe(200);

    expect((await listUnits()).status).toBe(400);
    await expect(postPage(s.open.id)).rejects.toMatchObject(NOT_FOUND);
  });
});

// The counts on the system pages cover every building at once, so they cannot go through a
// rule that gives nothing outside a building. They have a rule of their own, which must stay
// theirs: a page or a route that read posts through it would be the way around again.
describe("countedInEveryBuilding", () => {
  const COUNTERS = ["src/app/admin/system/page.tsx", "src/app/admin/system/buildings/page.tsx", "src/app/api/admin/system/stats/route.ts"];

  const sources = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === "generated" ? [] : sources(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

  it("is named by the three files that count, and the file that defines it", () => {
    const named = sources("src").filter((path) => readFileSync(path, "utf8").includes("countedInEveryBuilding"));

    expect(named.sort()).toEqual([...COUNTERS, "src/lib/post-filters.ts"].sort());
  });

  it("is only ever handed to a count", () => {
    for (const path of COUNTERS) {
      const source = readFileSync(path, "utf8");
      const uses = source.match(/^.*\bvisiblePosts\b.*$|^.*countedInEveryBuilding\(.*$/gm) ?? [];
      const reads = uses.filter((line) => !/import |const visiblePosts = countedInEveryBuilding\(session\);|\bcount\(\{ where: |_count: \{ select: \{.*posts: \{ where: visiblePosts \}/.test(line));
      expect(reads, path).toEqual([]);
    }
  });

  // The three files ask for "manage_buildings" before they count. The rule asks again, for
  // whoever hands it a viewer some day without having asked.
  it("counts nothing for anybody but a system admin", async () => {
    const count = (viewer: Parameters<typeof countedInEveryBuilding>[0]) => prisma.post.count({ where: countedInEveryBuilding(viewer) });

    expect(await count(adminViewer("system_admin", null))).toBe(2);
    expect(await count(adminViewer("tenant_rep", s.building.id))).toBe(0);
    expect(await count(adminViewer("mgmt_rep", s.building.id))).toBe(0);
    // A viewer on the management side that carries everything a system admin holds.
    expect(await count({ ...adminViewer("system_admin", null), side: "management" })).toBe(0);
  });
});
