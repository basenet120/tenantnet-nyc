import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { governanceKeeper, modeWhileWriting, notFoundResponse, readInput } from "@/lib/governance";
import { mayAttach, motionInput } from "@/lib/motions";

/**
 * Writes the draft of a motion: `{ title, body?, anonymous, meetingId? }`. Nobody but those
 * who keep motions sees a draft, and nothing about one is recorded.
 */
export async function POST(request: Request) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, motionInput);
  if ("refusal" in read) return read.refusal;

  const result = await prisma.$transaction(async (tx) => {
    const rules = await modeWhileWriting(tx, buildingId);
    if (!rules) return "Building";
    if (!(await mayAttach(tx, session, read.input.meetingId))) return "Meeting";
    return tx.motion.create({ data: { ...read.input, buildingId, mode: rules.mode }, select: { id: true } });
  });
  return typeof result === "string" ? notFoundResponse(result) : NextResponse.json(result, { status: 201 });
}
