import { NextResponse } from "next/server";
import { governanceKeeper, notFoundResponse } from "@/lib/governance";
import { openMotion } from "@/lib/motions";

const REFUSED = {
  not_a_draft: "This motion was opened already",
  nobody: "No unit could vote on it yet: a unit has to be registered and, where a board governs, to have a weight",
  unequal: "Units have unequal weights here, and the total of an anonymous vote would tell how some of them voted. Make it a roll call.",
};

/** Opens a draft for voting. From here on its text, its type, its voters and its rules are fixed. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;

  const result = await openMotion(who.session, who.buildingId, (await params).id);
  if (!("refused" in result)) return NextResponse.json({ ok: true });
  if (result.refused === "not_found") return notFoundResponse("Motion");
  return NextResponse.json({ error: REFUSED[result.refused] }, { status: 409 });
}
