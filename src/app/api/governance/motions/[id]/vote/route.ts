import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { notFoundResponse, readInput, Refused } from "@/lib/governance";
import { VOTE_CHOICES, isOneOf } from "@/lib/governance-limits";
import { castVote } from "@/lib/motions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

const REFUSED = {
  not_open: ["This motion is not open for voting", 409],
  already_voted: ["Your unit has voted already. A vote cannot be changed", 409],
  not_listed: ["Your unit was not on the list of voters when this motion was opened", 403],
} as const;

/**
 * Casts the vote of the caller's unit: `{ choice }`, yes, no or abstain. For good: a vote is
 * not changed and not taken back. An admin of any role never votes. The answer does not
 * repeat the choice, and nothing here logs it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.type !== "unit") return NextResponse.json({ error: "Only a unit votes" }, { status: 403 });

  const read = await readInput(request, ({ choice }) => {
    if (!isOneOf(VOTE_CHOICES, choice)) throw new Refused("Choose yes, no or abstain");
    return choice;
  });
  if ("refusal" in read) return read.refusal;

  const limited = enforceRateLimitFor(callerKey(session), "vote", { limit: 60, windowMs: 60 * 60 * 1000 });
  if (limited) {
    return NextResponse.json({ error: "Too many attempts. Please try again later." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } });
  }

  const result = await castVote(session, (await params).id, read.input);
  if (result === "voted") return NextResponse.json({ ok: true }, { status: 201 });
  if (result === "not_found") return notFoundResponse("Motion");
  const [error, status] = REFUSED[result];
  return NextResponse.json({ error }, { status });
}
