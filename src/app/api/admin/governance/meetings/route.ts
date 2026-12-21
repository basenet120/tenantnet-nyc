import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { governanceKeeper, modeWhileWriting, notFoundResponse, readInput } from "@/lib/governance";
import { meetingInput } from "@/lib/meetings";
import { newYorkLocal } from "@/lib/new-york-time";

/** Calls a meeting: `{ title, startsAt, place?, agenda? }`. The building sees it at once. */
export async function POST(request: Request) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, meetingInput);
  if ("refusal" in read) return read.refusal;

  const meeting = await audited(session, async (tx, record) => {
    const rules = await modeWhileWriting(tx, buildingId);
    if (!rules) return null;
    const called = await tx.meeting.create({ data: { ...read.input, buildingId, mode: rules.mode, calledByRole: session.role }, select: { id: true } });
    await record({ kind: "meeting_called", buildingId, subjectId: called.id, details: { date: newYorkLocal(read.input.startsAt).slice(0, 10) } });
    return called;
  });
  return meeting ? NextResponse.json(meeting, { status: 201 }) : notFoundResponse("Building");
}
