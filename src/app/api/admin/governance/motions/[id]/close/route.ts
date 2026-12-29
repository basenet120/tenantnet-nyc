import { NextResponse } from "next/server";
import { governanceKeeper, notFoundResponse } from "@/lib/governance";
import { closeMotion } from "@/lib/motions";

/** Closes a motion and works out its result. Final. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;

  const result = await closeMotion(who.session, who.buildingId, (await params).id);
  if (!("refused" in result)) return NextResponse.json({ outcome: result.outcome });
  if (result.refused === "not_found") return notFoundResponse("Motion");
  return NextResponse.json({ error: "This motion is not open for voting" }, { status: 409 });
}
