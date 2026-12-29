import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { boardKeeper, modeWhileWriting, notFoundResponse, readInput, weighedUnitWhere } from "@/lib/governance";
import { fromWeight } from "@/lib/votes";
import { listWeights, sum, votersIn, weightText, weightsInput } from "@/lib/weights";

/**
 * Enters what units' votes weigh: `{ weights: [{ unitId, weight }] }`, a weight typed as
 * text, "" for none. Units left out of the list keep theirs. Each change has its own entry
 * in the log, whose details are for that unit and the admins who read every detail.
 */
export async function PUT(request: Request) {
  const who = await boardKeeper();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId, mode } = who;

  const read = await readInput(request, (body) => weightsInput(mode, body));
  if ("refusal" in read) return read.refusal;
  const typed = read.input;

  const result = await audited(session, async (tx, record) => {
    // One at a time for each building: two requests cannot together pass 100 percent.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`weights:${buildingId}`}))`;
    // The weights were read as shares or as percent: not if the building has changed since.
    if ((await modeWhileWriting(tx, buildingId))?.mode !== mode) return "Building";
    const units = await tx.unit.findMany({ where: { AND: [{ id: { in: [...typed.keys()] } }, weighedUnitWhere(session)] }, select: { id: true, label: true } });
    if (units.length !== typed.size) return "Unit";

    const now = new Map((await listWeights(tx, session, mode)).map((unit) => [unit.unitId, unit.weight]));
    for (const unit of units) {
      const weight = typed.get(unit.id) ?? null;
      const text = weight === null ? "" : weightText(weight);
      if (now.get(unit.id) === text) continue;
      const stored = mode === "coop" ? { shares: weight === null ? null : Number(text) } : { percent: weight === null ? null : fromWeight(weight) };
      await tx.unitWeight.upsert({ where: { unitId: unit.id }, create: { unitId: unit.id, ...stored }, update: stored });
      await record({
        kind: "weight_changed",
        buildingId,
        unitId: unit.id,
        subjectId: unit.id,
        restricted: true,
        details: { unit: { unit: unit.label }, weight: weight === null ? { code: "weight_none" } : mode === "coop" ? text : `${text}%` },
      });
    }
    if (mode === "condo" && (await votersIn(tx, buildingId, mode)).entered > sum([BigInt(1_000_000)])) throw new OverAHundred();
    return null;
  }).catch((error: unknown) => {
    if (error instanceof OverAHundred) return error;
    throw error;
  });
  if (result instanceof OverAHundred) return NextResponse.json({ error: "Together the units would have more than 100 percent" }, { status: 409 });
  return result ? notFoundResponse(result) : NextResponse.json({ ok: true });
}

/** Undoes the whole request: some of its weights were stored already. */
class OverAHundred extends Error {}
