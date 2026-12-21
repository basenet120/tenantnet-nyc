import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { Refused, governanceKeeper, isBoard, modeWhileWriting, notFoundResponse, readInput } from "@/lib/governance";
import { keepsMeetings, kindsFor, meetingInput } from "@/lib/meetings";
import { newYorkLocal } from "@/lib/new-york-time";

/**
 * Calls a meeting: `{ title, startsAt, place?, agenda?, closed? }`. The building sees it at
 * once. A closed session is for the members of a board and stays closed: "board" calls one,
 * and "association" does not.
 */
export async function POST(request: Request) {
  const who = await governanceKeeper("association", "board");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, (body) => {
    if (body.closed !== undefined && typeof body.closed !== "boolean") throw new Refused("Say whether this is a closed session");
    return { ...meetingInput(body), closed: body.closed ?? false };
  });
  if ("refusal" in read) return read.refusal;
  const { closed, startsAt } = read.input;
  if (!keepsMeetings(session, closed)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const meeting = await audited(session, async (tx, record) => {
    const rules = await modeWhileWriting(tx, buildingId);
    // An association has no closed sessions: its meetings are for all its tenants.
    if (!rules || (closed && !isBoard(rules.mode))) return null;
    const called = await tx.meeting.create({ data: { ...read.input, buildingId, mode: rules.mode, calledByRole: session.role }, select: { id: true } });
    await record({ kind: kindsFor(closed).called, buildingId, subjectId: called.id, details: { date: newYorkLocal(startsAt).slice(0, 10) } });
    return called;
  });
  return meeting ? NextResponse.json(meeting, { status: 201 }) : notFoundResponse("Building");
}
