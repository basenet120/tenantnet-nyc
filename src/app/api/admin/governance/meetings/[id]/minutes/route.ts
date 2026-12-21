import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { governanceKeeper, notFoundResponse, readInput, Refused, textOf } from "@/lib/governance";
import { GOVERNANCE_LIMITS } from "@/lib/governance-limits";
import { lockMeeting } from "@/lib/meetings";
import { newYorkLocal } from "@/lib/new-york-time";

type Context = { params: Promise<{ id: string }> };

/** Saves minutes, or a correction, that are still being written: `{ body }`. Only their keepers see them, and nothing is recorded. */
export async function PUT(request: Request, { params }: Context) {
  const who = await governanceKeeper("association", "board");
  if ("refusal" in who) return who.refusal;
  const { session } = who;

  const read = await readInput(request, ({ body }) => textOf(body, "The minutes", GOVERNANCE_LIMITS.minutes));
  if ("refusal" in read) return read.refusal;

  const { id } = await params;
  const saved = await audited(session, async (tx) => {
    const meeting = await lockMeeting(tx, session, id);
    if (!meeting) return "not_found";
    if (!meeting.keeps) return "not_theirs";
    await tx.meeting.update({ where: { id }, data: { minutesDraft: read.input } });
    return "saved";
  });
  if (saved === "not_found") return notFoundResponse("Meeting");
  return saved === "saved" ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

/**
 * Publishes the minutes of a meeting, or a correction to them: `{ body, correction }`. What
 * is published is never changed. `correction` says which of the two the writer meant: when
 * someone else published in the meantime, a second text does not go out unnoticed.
 */
export async function POST(request: Request, { params }: Context) {
  const who = await governanceKeeper("association", "board");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, ({ body, correction }) => {
    if (typeof correction !== "boolean") throw new Refused("Say whether this is a correction");
    return { body: textOf(body, "The minutes", GOVERNANCE_LIMITS.minutes, { required: true }), correction };
  });
  if ("refusal" in read) return read.refusal;
  const { body, correction } = read.input;

  const { id } = await params;
  const result = await audited(session, async (tx, record) => {
    const meeting = await lockMeeting(tx, session, id);
    if (!meeting) return "not_found";
    if (!meeting.keeps) return "not_theirs";
    if (meeting.published !== correction) return "moved_on";
    await tx.meetingMinutes.create({ data: { meetingId: id, body, publishedByRole: session.role }, select: { id: true } });
    await tx.meeting.update({ where: { id }, data: { minutesDraft: "" } });
    await record({ kind: correction ? meeting.kinds.corrected : meeting.kinds.published, buildingId, subjectId: id, details: { date: newYorkLocal(meeting.startsAt).slice(0, 10) } });
    return "published";
  });
  if (result === "not_found") return notFoundResponse("Meeting");
  if (result === "not_theirs") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (result === "moved_on") {
    return NextResponse.json({ error: correction ? "No minutes of this meeting are published yet" : "Minutes of this meeting were published already. Load the page again to publish a correction." }, { status: 409 });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
