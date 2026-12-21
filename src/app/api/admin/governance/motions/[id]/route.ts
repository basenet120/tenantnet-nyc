import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { governanceKeeper, notFoundResponse, readInput } from "@/lib/governance";
import { lockMotion, mayAttach, motionInput } from "@/lib/motions";

type Context = { params: Promise<{ id: string }> };

const answer = (result: "done" | "Motion" | "Meeting" | "not_a_draft") => {
  if (result === "done") return NextResponse.json({ ok: true });
  if (result !== "not_a_draft") return notFoundResponse(result);
  return NextResponse.json({ error: "This motion was opened for voting: it cannot be changed or removed" }, { status: 409 });
};

/** Changes the draft of a motion. The request carries the whole draft, as POST does. */
export async function PUT(request: Request, { params }: Context) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session } = who;

  const read = await readInput(request, motionInput);
  if ("refusal" in read) return read.refusal;

  const { id } = await params;
  return answer(
    await prisma.$transaction(async (tx) => {
      const motion = await lockMotion(tx, session, id, "update");
      if (!motion) return "Motion";
      if (motion.status !== "draft") return "not_a_draft";
      if (!(await mayAttach(tx, session, read.input.meetingId))) return "Meeting";
      await tx.motion.update({ where: { id }, data: read.input });
      return "done";
    }),
  );
}

/** Removes the draft of a motion. A motion that was opened is a record. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session } = who;

  const { id } = await params;
  return answer(
    await prisma.$transaction(async (tx) => {
      const motion = await lockMotion(tx, session, id, "update");
      if (!motion) return "Motion";
      if (motion.status !== "draft") return "not_a_draft";
      await tx.motion.delete({ where: { id } });
      return "done";
    }),
  );
}
