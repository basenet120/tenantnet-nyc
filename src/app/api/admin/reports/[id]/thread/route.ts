import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { THREAD_TITLE_LIMIT, threadReport, type ThreadTarget } from "@/lib/reports";

/** `{ title }` for a new thread, `{ threadId }` for an existing one, `{ threadId: null }` for none. */
function threadTarget(body: unknown): ThreadTarget | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const { title, threadId } = body as Record<string, unknown>;
  if ((title === undefined) === (threadId === undefined)) return null;

  if (title !== undefined) {
    if (typeof title !== "string") return null;
    const name = title.trim();
    // Postgres cannot store a NUL character.
    if (!name || name.length > THREAD_TITLE_LIMIT || name.includes("\0")) return null;
    return { title: name };
  }
  if (threadId === null) return { threadId: null };
  return typeof threadId === "string" && threadId ? { threadId } : null;
}

/**
 * Puts a sent report into a thread of the building's inbox, or takes it out. For an admin
 * whose role holds "reports": the tenant rep, and a system admin who has entered the building.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!can(session, "reports")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const target = threadTarget(await request.json().catch(() => null));
  if (!target) {
    return NextResponse.json(
      { error: `Give either a thread, or a name of up to ${THREAD_TITLE_LIMIT} characters for a new one` },
      { status: 400 },
    );
  }

  const { id } = await params;
  const result = await threadReport(session, id, target);
  if (!result) {
    return NextResponse.json({ error: "Report or thread not found" }, { status: 404 });
  }
  return NextResponse.json(result);
}
