import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession, sessionBuildingId, type SessionData } from "@/lib/auth";
import { KEEPER_RATE_LIMIT, mutualAidReader, readResourceInput, type ResourceInput } from "@/lib/mutual-aid";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
type AdminSession = Extract<NonNullable<SessionData>, { type: "admin" }>;

const FIELDS = ["name", "description", "phone", "address", "url"] as const satisfies readonly (keyof ResourceInput)[];

/**
 * Who may change the list, and in which building: the admin's session and the building it
 * is in, or the answer to refuse with. A unit reads the list and changes nothing; a
 * management rep is not shown it; a system admin enters the building first.
 */
async function keeper(): Promise<{ session: AdminSession; buildingId: string } | { refusal: NextResponse }> {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return { refusal: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (mutualAidReader(session) !== "keeper") {
    return { refusal: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return { refusal: NextResponse.json({ error: "Enter a building first" }, { status: 400 }) };
  }
  return { session, buildingId };
}

function tooMany(session: AdminSession): NextResponse | null {
  const limited = enforceRateLimitFor(callerKey(session), "mutual-aid-keeper", KEEPER_RATE_LIMIT);
  return (
    limited &&
    NextResponse.json({ error: "Too many changes. Please try again later." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } })
  );
}

const NOT_FOUND = () => NextResponse.json({ error: "Entry not found" }, { status: 404 });

/** Postgres cannot look up a NUL character: such an id names nothing. */
const names = (id: string) => Boolean(id) && !id.includes("\0");

/**
 * Changes an entry: the request carries the whole entry, as POST does. An entry of another
 * building is not found. Recorded when something changed, and not when the entry was saved
 * as it was.
 */
export async function PUT(request: Request, { params }: Context) {
  const who = await keeper();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const input = readResourceInput(await request.json().catch(() => null));
  if ("refusal" in input) return input.refusal;

  const limited = tooMany(session);
  if (limited) return limited;

  const { id } = await params;
  const resource = names(id)
    ? await audited(session, async (tx, record) => {
        const existing = await tx.localResource.findFirst({ where: { id, buildingId } });
        if (!existing) return null;
        if (FIELDS.every((field) => existing[field] === input[field])) return existing;
        await record({ kind: "resource_changed", buildingId, subjectId: id });
        return tx.localResource.update({ where: { id }, data: input });
      })
    : null;
  if (!resource) return NOT_FOUND();

  return NextResponse.json(Object.fromEntries([["id", id], ...FIELDS.map((field) => [field, resource[field]])]));
}

/** Removes an entry. An entry of another building is not found. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await keeper();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const limited = tooMany(session);
  if (limited) return limited;

  const { id } = await params;
  const removed = names(id)
    ? await audited(session, async (tx, record) => {
        const existing = await tx.localResource.findFirst({ where: { id, buildingId }, select: { id: true } });
        if (!existing) return false;
        await record({ kind: "resource_removed", buildingId, subjectId: id });
        await tx.localResource.delete({ where: { id } });
        return true;
      })
    : false;
  if (!removed) return NOT_FOUND();

  return NextResponse.json({ ok: true });
}
