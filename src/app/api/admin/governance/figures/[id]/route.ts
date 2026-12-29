import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { figureInput } from "@/lib/figures";
import { boardKeeper, figureWhere, namesRow, notFoundResponse, readInput } from "@/lib/governance";

type Context = { params: Promise<{ id: string }> };
const FIELDS = ["kind", "year", "name", "plannedCents", "actualCents"] as const;

/** Changes a line. The request carries the whole line, as POST does. */
export async function PUT(request: Request, { params }: Context) {
  const who = await boardKeeper();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, figureInput);
  if ("refusal" in read) return read.refusal;
  const { input } = read;

  const { id } = await params;
  if (!namesRow(id)) return notFoundResponse("Line");
  const found = await audited(session, async (tx, record) => {
    const line = await tx.financialFigure.findFirst({ where: { AND: [{ id }, figureWhere(session)] } });
    if (!line) return false;
    if (FIELDS.every((field) => line[field] === input[field])) return true;
    await tx.financialFigure.update({ where: { id }, data: { ...input, updatedByRole: session.role } });
    await record({ kind: "figure_changed", buildingId, subjectId: id, details: { year: String(input.year) } });
    return true;
  });
  return found ? NextResponse.json({ ok: true }) : notFoundResponse("Line");
}

/** Removes a line. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await boardKeeper();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const { id } = await params;
  if (!namesRow(id)) return notFoundResponse("Line");
  const removed = await audited(session, async (tx, record) => {
    const line = await tx.financialFigure.findFirst({ where: { AND: [{ id }, figureWhere(session)] }, select: { year: true } });
    if (!line) return false;
    await record({ kind: "figure_removed", buildingId, subjectId: id, details: { year: String(line.year) } });
    await tx.financialFigure.delete({ where: { id } });
    return true;
  });
  return removed ? NextResponse.json({ ok: true }) : notFoundResponse("Line");
}
