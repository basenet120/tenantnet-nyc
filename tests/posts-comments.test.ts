import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createBulletin } from "@/app/api/admin/bulletin/route";
import { POST as createComment } from "@/app/api/comments/route";
import { POST as createPostRoute } from "@/app/api/posts/route";
import PostPage from "@/app/post/[id]/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { prisma } from "@/lib/db";
import { blobStoreHost, uploadedImageUrl } from "@/lib/uploads";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { elementsNamed, pageText } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Who is emailed about a post or a comment is covered in notifications.test.ts.

// A token shaped like a real one: vercel_blob_rw_<store id>_<secret>.
const BLOB_TOKEN = "vercel_blob_rw_TestStore123_notarealsecret";
const STORE = "https://teststore123.public.blob.vercel-storage.com";
const UPLOADED = `${STORE}/uploads/1766000000000-photo.jpg`;

const FOREIGN_URLS = [
  ["another site", "https://tracker.example.test/pixel.gif"],
  ["another Blob store", "https://otherstore.public.blob.vercel-storage.com/uploads/photo.jpg"],
  ["the store's name as a subdomain of another site", "https://teststore123.public.blob.vercel-storage.com.example.test/uploads/photo.jpg"],
  ["the store's name as a username", "https://teststore123.public.blob.vercel-storage.com@example.test/uploads/photo.jpg"],
  ["the store's name behind a backslash", "https://example.test\\@teststore123.public.blob.vercel-storage.com/uploads/photo.jpg"],
  ["the store over http", "http://teststore123.public.blob.vercel-storage.com/uploads/photo.jpg"],
  ["the store on another port", "https://teststore123.public.blob.vercel-storage.com:8443/uploads/photo.jpg"],
  ["a file outside uploads/", `${STORE}/elsewhere/photo.jpg`],
  ["a path that climbs out of uploads/", `${STORE}/uploads/../elsewhere/photo.jpg`],
  ["a URL with a query string", `${UPLOADED}?download=1`],
  ["a URL with a fragment", `${UPLOADED}#x`],
  ["the store with a username and password", "https://user:password@teststore123.public.blob.vercel-storage.com/uploads/photo.jpg"],
  ["the store's name with a trailing dot", "https://teststore123.public.blob.vercel-storage.com./uploads/photo.jpg"],
  ["a path that climbs out with encoded dots", `${STORE}/uploads/%2e%2e/elsewhere/photo.jpg`],
  ["a URL of more than 2,048 characters", `${STORE}/uploads/${"a".repeat(2048)}.jpg`],
  ["a javascript: URL", "javascript:alert(document.cookie)"],
  ["a data: URL", "data:image/svg+xml,<svg onload=alert(1)>"],
  ["a protocol-relative URL", "//teststore123.public.blob.vercel-storage.com/uploads/photo.jpg"],
  ["a path on this site", "/uploads/photo.jpg"],
  ["an empty string", ""],
  ["a number", 42],
  ["an object", { url: UPLOADED }],
] as const;

async function tenant() {
  const building = await createBuilding();
  const section = await createSection(building.id);
  const unit = await createUnit(building.id);
  await signInAsUnit(unit);
  return { building, section, unit };
}

const postRequest = (body: unknown) => apiRequest("/api/posts", { body });
const commentRequest = (body: unknown) => apiRequest("/api/comments", { body });
/** A POST whose body is empty, which is not JSON. */
const malformed = (path: string) => apiRequest(path, { method: "POST", headers: { "content-type": "application/json" } });

describe("uploadedImageUrl", () => {
  it("works out the store's public host from the token, as @vercel/blob does", () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", BLOB_TOKEN);
    expect(blobStoreHost()).toBe("teststore123.public.blob.vercel-storage.com");
    expect(uploadedImageUrl(UPLOADED)).toBe(UPLOADED);
  });

  it.each(FOREIGN_URLS)("refuses %s", (_, url) => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", BLOB_TOKEN);
    expect(uploadedImageUrl(url)).toBeNull();
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["not a Blob token", "some-other-secret"],
  ])("refuses every URL when BLOB_READ_WRITE_TOKEN is %s", (_, token) => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", token);
    expect(blobStoreHost()).toBeNull();
    expect(uploadedImageUrl(UPLOADED)).toBeNull();
    expect(uploadedImageUrl("https://.public.blob.vercel-storage.com/uploads/photo.jpg")).toBeNull();
  });
});

describe("POST /api/posts", () => {
  beforeEach(() => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", BLOB_TOKEN);
  });

  it("stores a post with images uploaded to this project's Blob store", async () => {
    const { section, unit } = await tenant();

    const response = await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", imageUrls: [UPLOADED] }));

    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect(await prisma.post.findUnique({ where: { id }, include: { images: true } })).toMatchObject({
      title: "Leak",
      body: "Under the sink.",
      unitId: unit.id,
      visibility: "building",
      language: "en",
      images: [{ url: UPLOADED }],
    });
  });

  it.each(FOREIGN_URLS)("refuses an image that is %s, and stores nothing", async (_, url) => {
    const { section } = await tenant();

    const response = await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", imageUrls: [UPLOADED, url] }));

    expect(response.status).toBe(400);
    expect(await prisma.post.count()).toBe(0);
    expect(await prisma.image.count()).toBe(0);
  });

  it("refuses image URLs that are not a list", async () => {
    const { section } = await tenant();

    const response = await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", imageUrls: UPLOADED }));

    expect(response.status).toBe(400);
    expect(await prisma.post.count()).toBe(0);
  });

  it("refuses a sixth image", async () => {
    const { section } = await tenant();

    const response = await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", imageUrls: Array(6).fill(UPLOADED) }));

    expect(response.status).toBe(400);
    expect(await prisma.post.count()).toBe(0);
  });

  it("refuses every image while no Blob store is configured, and still takes a post without one", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    const { section } = await tenant();
    const post = { title: "Leak", sectionId: section.id, content: "Under the sink." };

    expect((await createPostRoute(postRequest({ ...post, imageUrls: [UPLOADED] }))).status).toBe(400);
    expect((await createPostRoute(postRequest({ ...post, imageUrls: [] }))).status).toBe(200);
    expect((await createPostRoute(postRequest(post))).status).toBe(200);
  });

  it("takes a title of 200 characters and a body of 10,000, and nothing longer", async () => {
    const { section } = await tenant();
    const post = { sectionId: section.id, title: "t".repeat(200), content: "b".repeat(10_000) };

    expect((await createPostRoute(postRequest(post))).status).toBe(200);
    expect((await createPostRoute(postRequest({ ...post, title: "t".repeat(201) }))).status).toBe(400);
    expect((await createPostRoute(postRequest({ ...post, content: "b".repeat(10_001) }))).status).toBe(400);
    expect(await prisma.post.count()).toBe(1);
  });

  it.each([
    ["a title that is not text", { title: { toString: "x" } }],
    ["a body that is not text", { content: 12345 }],
    ["a blank title", { title: "   " }],
    ["a blank body", { content: "\n\n" }],
    ["a section id that is not text", { sectionId: { id: "x" } }],
    ["a language the site does not have", { language: "xx" }],
    ["a language that is the name of an object method", { language: "constructor" }],
    ["a visibility that is not one of the four levels", { visibility: "Admin_only" }],
  ])("refuses %s", async (_, change) => {
    const { section } = await tenant();

    const response = await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", ...change }));

    expect(response.status).toBe(400);
    expect(await prisma.post.count()).toBe(0);
  });

  it("refuses a body that is not JSON", async () => {
    await tenant();

    expect((await createPostRoute(malformed("/api/posts"))).status).toBe(400);
  });

  it("keeps a supported language and an admin-only visibility", async () => {
    const { section } = await tenant();

    const response = await createPostRoute(
      postRequest({ title: "Gotera", sectionId: section.id, content: "Debajo del fregadero.", language: "es", visibility: "admin_only" }),
    );

    const { id } = await response.json();
    expect(await prisma.post.findUnique({ where: { id } })).toMatchObject({ language: "es", visibility: "admin_only", title: "Gotera" });
  });

  it("is refused for a management rep, who reads and comments but does not post", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id, { slug: "issues" });
    await signInAsAdmin(await createAdmin("mgmt_rep", building.id));
    const sectionPage = () => SectionFeedPage({ params: Promise.resolve({ slug: "issues" }), searchParams: Promise.resolve({}) });

    const response = await createPostRoute(postRequest({ title: "Notice", sectionId: section.id, content: "From management." }));

    expect(response.status).toBe(403);
    expect(await prisma.post.count()).toBe(0);
    // The section page does not offer what the route refuses; everyone else still gets the button.
    expect(pageText(await sectionPage())).not.toContain("/new-post");
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    expect(pageText(await sectionPage())).toContain("/new-post?section=issues");
    await signInAsUnit(await createUnit(building.id));
    expect(pageText(await sectionPage())).toContain("/new-post?section=issues");
  });

  it("takes 20 posts an hour from one caller, then asks them to wait", async () => {
    const { building, section } = await tenant();
    const post = () => createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", language: "es" }));
    for (let n = 0; n < 20; n++) {
      expect((await post()).status).toBe(200);
    }

    const blocked = await post();

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await prisma.post.count()).toBe(20);
    // The limit follows the caller: the next unit is not held up.
    await signInAsUnit(await createUnit(building.id));
    expect((await post()).status).toBe(200);
  });

  it("does not count a post that was refused against the caller", async () => {
    const { section } = await tenant();
    for (let n = 0; n < 25; n++) {
      await createPostRoute(postRequest({ title: "", sectionId: section.id, content: "Under the sink." }));
    }

    expect((await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink." }))).status).toBe(200);
  });

  // Postgres cannot store a NUL character in text: without this check the insert fails and the caller gets a 500.
  it.each([
    ["title", { title: "Leak\u0000" }],
    ["body", { content: "Under\u0000 the sink." }],
    ["section", { sectionId: "section\u0000" }],
  ])("refuses a %s with a NUL character in it, and stores nothing", async (_, change) => {
    const { section } = await tenant();

    const response = await createPostRoute(postRequest({ title: "Leak", sectionId: section.id, content: "Under the sink.", ...change }));

    expect(response.status).toBe(400);
    expect(await prisma.post.count()).toBe(0);
  });
});

describe("POST /api/comments", () => {
  beforeEach(() => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", BLOB_TOKEN);
  });

  async function tenantWithPost() {
    const { section, unit } = await tenant();
    return { unit, post: await createPost(section, { unitId: unit.id }) };
  }

  it("stores a comment with images uploaded to this project's Blob store", async () => {
    const { post, unit } = await tenantWithPost();

    const response = await createComment(commentRequest({ postId: post.id, content: "Same here.", imageUrls: [UPLOADED] }));

    expect(response.status).toBe(200);
    expect(await prisma.comment.findMany({ include: { images: true } })).toMatchObject([
      { postId: post.id, unitId: unit.id, body: "Same here.", language: "en", images: [{ url: UPLOADED }] },
    ]);
  });

  it.each(FOREIGN_URLS)("refuses an image that is %s, and stores nothing", async (_, url) => {
    const { post } = await tenantWithPost();

    const response = await createComment(commentRequest({ postId: post.id, content: "Same here.", imageUrls: [url] }));

    expect(response.status).toBe(400);
    expect(await prisma.comment.count()).toBe(0);
    expect(await prisma.image.count()).toBe(0);
  });

  it("takes 60 comments an hour from one caller, then asks them to wait", async () => {
    const { post } = await tenantWithPost();
    const comment = () => createComment(commentRequest({ postId: post.id, content: "Same here.", language: "es" }));
    for (let n = 0; n < 60; n++) {
      expect((await comment()).status).toBe(200);
    }

    const blocked = await comment();

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await prisma.comment.count()).toBe(60);
  });

  it("refuses a fourth image, and image URLs that are not a list", async () => {
    const { post } = await tenantWithPost();
    const comment = { postId: post.id, content: "Same here." };

    expect((await createComment(commentRequest({ ...comment, imageUrls: Array(4).fill(UPLOADED) }))).status).toBe(400);
    expect((await createComment(commentRequest({ ...comment, imageUrls: { 0: UPLOADED, length: 1 } }))).status).toBe(400);
    expect(await prisma.comment.count()).toBe(0);
  });

  it("takes a comment of 5,000 characters, and nothing longer", async () => {
    const { post } = await tenantWithPost();

    expect((await createComment(commentRequest({ postId: post.id, content: "c".repeat(5_000) }))).status).toBe(200);
    expect((await createComment(commentRequest({ postId: post.id, content: "c".repeat(5_001) }))).status).toBe(400);
    expect(await prisma.comment.count()).toBe(1);
  });

  it.each([
    ["a body that is not text", { content: ["Same here."] }],
    ["a blank body", { content: "  " }],
    ["a post id that is not text", { postId: { id: "x" } }],
    ["a language the site does not have", { language: "xx" }],
    ["a language that is the name of an object method", { language: "toString" }],
  ])("refuses %s", async (_, change) => {
    const { post } = await tenantWithPost();

    const response = await createComment(commentRequest({ postId: post.id, content: "Same here.", ...change }));

    expect(response.status).toBe(400);
    expect(await prisma.comment.count()).toBe(0);
  });

  it("refuses a body that is not JSON", async () => {
    await tenantWithPost();

    expect((await createComment(malformed("/api/comments"))).status).toBe(400);
  });

  it.each([
    ["body", (postId: string) => ({ postId, content: "Same\u0000 here." })],
    ["post id", (postId: string) => ({ postId: `${postId}\u0000`, content: "Same here." })],
  ])("refuses a %s with a NUL character in it, and stores nothing", async (_, body) => {
    const { post } = await tenantWithPost();

    const response = await createComment(commentRequest(body(post.id)));

    expect(response.status).toBe(400);
    expect(await prisma.comment.count()).toBe(0);
  });
});

describe("POST /api/admin/bulletin", () => {
  it("holds a bulletin to the same lengths as a post", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    const bulletin = { sectionId: section.id, title: "t".repeat(200), content: "b".repeat(10_000) };
    const send = (body: unknown) => createBulletin(apiRequest("/api/admin/bulletin", { body }));

    expect((await send(bulletin)).status).toBe(200);
    expect((await send({ ...bulletin, title: "t".repeat(201) })).status).toBe(400);
    expect((await send({ ...bulletin, content: "b".repeat(10_001) })).status).toBe(400);
    expect((await send({ ...bulletin, title: 7 })).status).toBe(400);
    expect(await prisma.post.count()).toBe(1);
  });

  it.each([
    ["title", { title: "Boiler\u0000" }],
    ["body", { content: "Tuesday\u0000 at 10am." }],
    ["section", { sectionId: "section\u0000" }],
  ])("refuses a %s with a NUL character in it, and stores nothing", async (_, change) => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    const response = await createBulletin(apiRequest("/api/admin/bulletin", { body: { title: "Boiler", content: "Tuesday at 10am.", sectionId: section.id, ...change } }));

    expect(response.status).toBe(400);
    expect(await prisma.post.count()).toBe(0);
  });
});

describe("the post page", () => {
  it("shows only the images that are in this project's Blob store", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", BLOB_TOKEN);
    const { section, unit } = await tenant();
    // Rows like these could be stored before image URLs were checked.
    const tracker = "https://tracker.example.test/pixel.gif";
    const post = await createPost(section, {
      unitId: unit.id,
      images: { create: [{ url: UPLOADED }, { url: tracker }] },
      comments: { create: [{ body: "Look", unitId: unit.id, images: { create: [{ url: "javascript:alert(1)" }, { url: UPLOADED }] } }] },
    });

    const page = await PostPage({ params: Promise.resolve({ id: post.id }) });

    expect(elementsNamed(page, "img").map((image) => image.src)).toEqual([UPLOADED, UPLOADED]);
    expect(elementsNamed(page, "a").map((link) => link.href)).toEqual([UPLOADED, UPLOADED]);
  });
});
