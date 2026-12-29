import { notFound, redirect } from "next/navigation";
import { NewPostForm } from "@/components/new-post-form";
import { getSession, sessionBuildingId, signedOutPath, type SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { postVisibilityWhere, sectionVisibilityWhere } from "@/lib/post-filters";
import { postLevelsFor } from "@/lib/post-input";
import { titled } from "@/lib/page-title";

type Query = { section?: string | string[]; draft?: string | string[] };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

/**
 * The draft `id`, for the unit that wrote it. Anyone else, and a post that is no longer a
 * draft, gets null: PUT /api/posts/[id] would refuse to change it.
 */
async function ownDraft(session: NonNullable<SessionData>, id: string) {
  // Postgres cannot look up a NUL character.
  if (session.type !== "unit" || id.includes("\0")) return null;
  const draft = await prisma.post.findFirst({
    where: { AND: [{ id, unitId: session.unitId, visibility: "draft" }, postVisibilityWhere(session)] },
    select: { id: true, title: true, body: true, sectionId: true, images: { select: { url: true }, orderBy: { createdAt: "asc" } } },
  });
  return draft && { id: draft.id, title: draft.title, content: draft.body, sectionId: draft.sectionId, imageUrls: draft.images.map((image) => image.url) };
}

export const generateMetadata = titled("new_post_title", (session, _, query) => {
  const draftId = one(query.draft);
  return !draftId || ownDraft(session, draftId);
});

/** Where a post is written, and where a draft is changed or posted (/new-post?draft=<id>). */
export default async function NewPostPage({ searchParams }: { searchParams: Promise<Query> }) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) redirect(await signedOutPath());

  // A management rep reads and comments: POST /api/posts refuses it. Sent away before
  // anything of the building is read.
  const levels = postLevelsFor(session);
  if (levels.length === 0) redirect("/dashboard");

  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const query = await searchParams;
  const draftId = one(query.draft);
  const wanted = one(query.section);

  const [sections, units, draft] = await Promise.all([
    prisma.section.findMany({
      where: { AND: [{ buildingId }, sectionVisibilityWhere(session)] },
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, slug: true, tenantOnly: true, mutualAid: true },
    }),
    // The units a post can name: every other unit of the building, by its label, which is
    // on every post that unit writes. Nothing else of a unit is read, and a unit nobody has
    // registered is listed like any other: which units have registered is not told here.
    session.type === "unit" && levels.includes("units")
      ? prisma.unit.findMany({
          where: { buildingId, id: { not: session.unitId } },
          orderBy: [{ floor: "asc" }, { letter: "asc" }],
          select: { id: true, label: true },
        })
      : [],
    draftId ? ownDraft(session, draftId) : null,
  ]);
  if (draftId && !draft) notFound();

  const preselected = draft?.sectionId ?? sections.find((section) => section.slug === wanted || section.id === wanted)?.id ?? "";

  return (
    <NewPostForm
      sections={sections.map(({ id, name, tenantOnly, mutualAid }) => ({ id, name, tenantOnly, mutualAid }))}
      units={units}
      levels={levels}
      draft={draft}
      initialSectionId={preselected}
      isAdmin={session.type === "admin"}
    />
  );
}
