import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { governanceKeeper, modeWhileWriting, notFoundResponse, readInput, Refused } from "@/lib/governance";
import { MAJORITY_RULES, QUORUM_PERCENT, isOneOf } from "@/lib/governance-limits";

/**
 * Sets a building's voting rules: `{ quorumPercent, majorityRule }`. They hold for the
 * motions opened from then on: an open motion keeps the rules it was opened under.
 */
export async function PUT(request: Request) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, ({ quorumPercent, majorityRule }) => {
    if (typeof quorumPercent !== "number" || !Number.isInteger(quorumPercent) || quorumPercent < QUORUM_PERCENT.min || quorumPercent > QUORUM_PERCENT.max) {
      throw new Refused(`The quorum is a whole number from ${QUORUM_PERCENT.min} to ${QUORUM_PERCENT.max} percent`);
    }
    if (!isOneOf(MAJORITY_RULES, majorityRule)) throw new Refused("Choose one of the majorities offered");
    return { quorumPercent, majorityRule };
  });
  if ("refusal" in read) return read.refusal;
  const rules = read.input;

  const saved = await audited(session, async (tx, record) => {
    // The row is changed below, so it is taken for this request alone from the start: two
    // requests that each shared it and then both wanted to write would stop each other.
    await tx.$queryRaw`SELECT 1 FROM "building_governance" WHERE "building_id" = ${buildingId} FOR UPDATE`;
    const now = await modeWhileWriting(tx, buildingId);
    if (!now) return false;
    if (now.quorumPercent === rules.quorumPercent && now.majorityRule === rules.majorityRule) return true;
    await tx.buildingGovernance.update({ where: { buildingId }, data: rules });
    await record({ kind: "voting_rules_changed", buildingId, details: { quorum: String(rules.quorumPercent), majority: { code: `majority_${rules.majorityRule}` } } });
    return true;
  });
  return saved ? NextResponse.json(rules) : notFoundResponse("Building");
}
