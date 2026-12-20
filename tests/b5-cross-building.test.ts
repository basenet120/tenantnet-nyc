import { beforeEach, describe, expect, it, vi } from "vitest";
import { PUT as updateSection } from "@/app/api/admin/sections/route";
import { POST as addComment } from "@/app/api/comments/route";
import { DELETE as deleteDraft, PUT as saveDraft } from "@/app/api/posts/[id]/route";
import { POST as addPost } from "@/app/api/posts/route";
import { GET as listSections } from "@/app/api/sections/route";
import { POST as translate } from "@/app/api/translate/route";
import NewPostPage from "@/app/new-post/page";
import PostPage from "@/app/post/[id]/page";
import { prisma } from "@/lib/db";
import { forgetAfterResponse } from "./helpers/after-response";
import {
  BY_ADMINS,
  BY_ANYONE,
  BY_POSTERS,
  CALLERS,
  MARK,
  changesMadeBy,
  expectNothingOfOther,
  expectOutOfReach,
  fromOther,
  twoBuildings,
  type Attempt,
} from "./helpers/cross-building";
import { createPost, createUnit } from "./helpers/factories";
import { elementsNamed, NOT_FOUND, redirectTo, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";

// Phases B5 and B6, asked about another building (tests/helpers/cross-building.ts): the
// routes that change, post or delete a draft, the units a post can name, the page a post is
// written on, and the flag that makes a section tenant-only.

// after() only works inside a real request. Here it keeps the work a route hands it, and
// changesMadeBy() does the work before it looks at what the request changed.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

beforeEach(forgetAfterResponse);

/**
 * The two buildings, with what these two phases add to the other one: a second unit, a
 * draft, a post to a named unit, and its organizing section made tenant-only.
 */
async function twoBuildingsWithLevels() {
  const f = await twoBuildings();
  const { other } = f;
  const secondUnit = await createUnit(other.building.id, { label: "2B", firstName: `${MARK}-second` });
  const byUnit = { unitId: other.unit.id };
  const draft = await createPost(other.section, { ...byUnit, title: `${MARK} draft`, body: `${MARK} draft body`, visibility: "draft" });
  const namedPost = await createPost(other.section, {
    ...byUnit,
    title: `${MARK} to a neighbour`,
    body: `${MARK} named body`,
    visibility: "units",
    recipients: { create: [{ unitId: secondUnit.id }] },
  });
  await prisma.section.update({ where: { id: other.ownSection.id }, data: { tenantOnly: true } });
  const recipients = await prisma.postRecipient.findMany({ where: { postId: namedPost.id } });
  other.ids.push(secondUnit.id, draft.id, namedPost.id, ...recipients.map((recipient) => recipient.id));

  // A draft of the caller's own, at home: what a unit could try to move next door.
  const homeDraft = await createPost(f.home.section, { unitId: f.home.unit.id, title: "Home draft", body: "Not finished.", visibility: "draft" });
  return { ...f, levels: { secondUnit, draft, namedPost, homeDraft } };
}

type Levels = Awaited<ReturnType<typeof twoBuildingsWithLevels>>;
type LevelsAttempt = Omit<Attempt, "request"> & { request: (f: Levels) => Promise<Response> };

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const POST_BODY = { title: "From next door", content: "Not for you." };
const put = (id: string, body: unknown) => saveDraft(apiRequest(`/api/posts/${id}`, { method: "PUT", body }), withId(id));
const newPostPage = (query: { section?: string; draft?: string } = {}) => NewPostPage({ searchParams: Promise.resolve(query) });

const ATTEMPTS: LevelsAttempt[] = [
  {
    attempt: "PUT /api/posts/[id] on its draft, posting it",
    request: (f) => put(f.levels.draft.id, { ...POST_BODY, sectionId: f.home.section.id, visibility: "building" }),
    status: BY_POSTERS,
  },
  {
    attempt: "PUT /api/posts/[id] on its post that is open to its building",
    request: (f) => put(f.other.publicPost.id, { ...POST_BODY, sectionId: f.home.section.id, visibility: "draft" }),
    status: BY_POSTERS,
  },
  {
    attempt: "DELETE /api/posts/[id] on its draft",
    request: (f) => deleteDraft(apiRequest("/api/posts/x", { method: "DELETE" }), withId(f.levels.draft.id)),
    status: BY_POSTERS,
  },
  {
    attempt: "POST /api/posts naming one of its units",
    request: (f) => addPost(apiRequest("/api/posts", { body: { ...POST_BODY, sectionId: f.home.section.id, visibility: "units", recipientUnitIds: [f.levels.secondUnit.id] } })),
    // An admin account names no units at all, whichever building they are in.
    status: { unit: 404, tenantRep: 400, mgmtRep: 403, systemAdmin: 400 },
  },
  {
    attempt: "POST /api/posts in its tenant-only section",
    request: (f) => addPost(apiRequest("/api/posts", { body: { ...POST_BODY, sectionId: f.other.ownSection.id } })),
    status: BY_POSTERS,
  },
  {
    attempt: "POST /api/comments on its draft",
    request: (f) => addComment(apiRequest("/api/comments", { body: { postId: f.levels.draft.id, content: "From next door." } })),
    status: BY_ANYONE,
  },
  {
    attempt: "POST /api/comments on its post to a named unit",
    request: (f) => addComment(apiRequest("/api/comments", { body: { postId: f.levels.namedPost.id, content: "From next door." } })),
    status: BY_ANYONE,
  },
  {
    attempt: "POST /api/translate for the title of its draft",
    request: (f) => translate(apiRequest("/api/translate", { body: { toLang: "en", sourceType: "post_title", sourceId: f.levels.draft.id } })),
    status: BY_ANYONE,
  },
  {
    attempt: "POST /api/translate for the body of its post to a named unit",
    request: (f) => translate(apiRequest("/api/translate", { body: { toLang: "es", sourceType: "post_body", sourceId: f.levels.namedPost.id } })),
    status: BY_ANYONE,
  },
  {
    attempt: "PUT /api/admin/sections making its section tenant-only",
    request: (f) => updateSection(apiRequest("/api/admin/sections", { method: "PUT", body: { id: f.other.section.id, tenantOnly: true } })),
    status: BY_ADMINS,
  },
  {
    attempt: "PUT /api/admin/sections opening its tenant-only section to management",
    request: (f) => updateSection(apiRequest("/api/admin/sections", { method: "PUT", body: { id: f.other.ownSection.id, tenantOnly: false } })),
    status: BY_ADMINS,
  },
];

describe.each(CALLERS)("what phases B5 and B6 add to another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("is out of reach of $attempt", async (attempt) => {
    const f = await twoBuildingsWithLevels();

    await expectOutOfReach(f, caller, attempt as Attempt);
  });

  it("is not found by the page of a post, at any level", async () => {
    const f = await twoBuildingsWithLevels();
    await f.signInAs[caller]();
    const postPage = (id: string) => PostPage({ params: Promise.resolve({ id }) });

    await expect(postPage(f.levels.draft.id)).rejects.toMatchObject(NOT_FOUND);
    await expect(postPage(f.levels.namedPost.id)).rejects.toMatchObject(NOT_FOUND);
    expect(fromOther(await rowsReadBy(() => postPage(f.levels.namedPost.id).catch(() => null)), f)).toEqual([]);
  });

  it("is missing from the list of sections, tenant-only or not", async () => {
    const f = await twoBuildingsWithLevels();
    await f.signInAs[caller]();

    const sections = await listSections();

    expect(sections.status).toBe(200);
    const text = await sections.text();
    expect(fromOther(text, f)).toEqual([]);
    expect(text).toContain("Home issues");
  });

  it("is neither read nor offered by the page a post is written on: its sections, its units, its drafts", async () => {
    const f = await twoBuildingsWithLevels();
    await f.signInAs[caller]();

    if (caller === "mgmtRep") {
      // A management rep does not post, and is sent away before anything is read.
      await expect(newPostPage()).rejects.toMatchObject(redirectTo("/dashboard"));
      expect(fromOther(await rowsReadBy(() => newPostPage({ draft: f.levels.draft.id }).catch(() => null)), f)).toEqual([]);
      return;
    }

    await expectNothingOfOther(f, () => newPostPage());
    // A section of the other building is not chosen for the caller, by its slug or by its id.
    for (const section of ["otherside-only", f.other.ownSection.id, f.other.section.id]) {
      await expectNothingOfOther(f, () => newPostPage({ section }));
      expect(elementsNamed(await newPostPage({ section }), "NewPostForm")[0]).toMatchObject({ initialSectionId: "" });
    }
    const form = elementsNamed(await newPostPage(), "NewPostForm")[0];
    expect(form.sections).toMatchObject([{ id: f.home.section.id, name: "Home issues" }]);
    // The only unit at home is the caller's own, or the caller is an admin: nobody to name.
    expect(form.units).toEqual([]);
    await expect(newPostPage({ draft: f.levels.draft.id })).rejects.toMatchObject(NOT_FOUND);
    expect(fromOther(await rowsReadBy(() => newPostPage({ draft: f.levels.draft.id }).catch(() => null)), f)).toEqual([]);
  });
});

describe("a unit's own draft", () => {
  it.each<[string, (f: Levels) => object]>([
    ["moved into a section of another building", (f) => ({ sectionId: f.other.section.id, visibility: "draft" })],
    ["posted in the tenant-only section of another building", (f) => ({ sectionId: f.other.ownSection.id, visibility: "building" })],
    ["addressed to a unit of another building", (f) => ({ sectionId: f.home.section.id, visibility: "units", recipientUnitIds: [f.levels.secondUnit.id] })],
  ])("cannot be %s", async (_, change) => {
    const f = await twoBuildingsWithLevels();
    await f.signInAs.unit();

    const { response, changes } = await changesMadeBy(() => put(f.levels.homeDraft.id, { title: "Home draft", content: "Finished.", ...change(f) }));

    expect(response.status).toBe(404);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("is still saved and posted at home, with nothing of the other building touched", async () => {
    const f = await twoBuildingsWithLevels();
    await f.signInAs.unit();

    const { response, changes } = await changesMadeBy(() => put(f.levels.homeDraft.id, { title: "Home draft", content: "Finished.", sectionId: f.home.section.id, visibility: "building" }));

    expect(response.status).toBe(200);
    expect(changes).toMatchObject([{ table: "posts", change: "changed", row: { id: f.levels.homeDraft.id, visibility: "building", building_id: f.home.building.id } }]);
  });
});
