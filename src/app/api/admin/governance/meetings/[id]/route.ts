import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { governanceKeeper, notFoundResponse, readInput } from "@/lib/governance";
import { lockMeeting, meetingInput } from "@/lib/meetings";
import { newYorkLocal } from "@/lib/new-york-time";

type Context = { params: Promise<{ id: string }> };

const answer = (result: "done" | "not_found" | "not_theirs" | "published" | "has_motions") => {
  if (result === "done") return NextResponse.json({ ok: true });
  if (result === "not_found") return notFoundResponse("Meeting");
  if (result === "not_theirs") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const error =
    result === "published"
      ? "The minutes of this meeting are published: it is a record now. Publish a correction instead."
      : "Motions belong to this meeting. Remove their drafts first; a motion that was opened keeps its meeting.";
  return NextResponse.json({ error }, { status: 409 });
};

/** Changes a meeting whose minutes are not published yet. The request carries the whole meeting, as POST does. */
export async function PUT(request: Request, { params }: Context) {
  const who = await governanceKeeper("association", "board");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, meetingInput);
  if ("refusal" in read) return read.refusal;
  const { input } = read;

  const { id } = await params;
  return answer(
    await audited(session, async (tx, record) => {
      const meeting = await lockMeeting(tx, session, id);
      if (!meeting) return "not_found";
      if (!meeting.keeps) return "not_theirs";
      if (meeting.published) return "published";
      if (meeting.title === input.title && meeting.place === input.place && meeting.agenda === input.agenda && meeting.startsAt.getTime() === input.startsAt.getTime()) return "done";
      await tx.meeting.update({ where: { id }, data: input });
      await record({ kind: meeting.kinds.changed, buildingId, subjectId: id, details: { date: newYorkLocal(input.startsAt).slice(0, 10) } });
      return "done";
    }),
  );
}

/** Calls a meeting off: only one with no published minutes and no motion. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await governanceKeeper("association", "board");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const { id } = await params;
  return answer(
    await audited(session, async (tx, record) => {
      const meeting = await lockMeeting(tx, session, id);
      if (!meeting) return "not_found";
      if (!meeting.keeps) return "not_theirs";
      if (meeting.published) return "published";
      if (meeting.hasMotions) return "has_motions";
      await record({ kind: meeting.kinds.removed, buildingId, subjectId: id, details: { date: newYorkLocal(meeting.startsAt).slice(0, 10) } });
      await tx.meeting.delete({ where: { id } });
      return "done";
    }),
  );
}
