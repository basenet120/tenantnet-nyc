import type { Building, Unit } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { ActiveMode, Choice, Figure, Majority } from "@/lib/governance-limits";

// Rows of an association or a board, written as the routes write them. The database's own
// triggers apply here too: who may vote is written before a motion opens, a vote while it
// is open.

// Money is kept in BIGINT columns, and rowsChanged() compares rows as JSON, which has no
// such number. Only for tests: the app never hands one to JSON.
Object.defineProperty(BigInt.prototype, "toJSON", { configurable: true, value(this: bigint) { return this.toString(); } });

/** Puts a building in `mode`, with the voting rules every building starts with unless told otherwise. */
export const setMode = (buildingId: string, mode: ActiveMode | "none", rules: { quorumPercent?: number; majorityRule?: Majority } = {}) =>
  prisma.buildingGovernance.upsert({ where: { buildingId }, create: { buildingId, mode, ...rules }, update: { mode, ...rules } });

const modeOf = async (buildingId: string): Promise<ActiveMode> => {
  const { mode } = await prisma.buildingGovernance.findUniqueOrThrow({ where: { buildingId } });
  if (mode === "none") throw new Error("Give the building a mode first: setMode()");
  return mode;
};

type MeetingOptions = Partial<{ title: string; startsAt: Date; place: string; agenda: string; closed: boolean; minutesDraft: string; minutes: string[] }>;

/** A meeting of the building's present mode, with `minutes` published: the first, then corrections. */
export async function createMeeting(building: Pick<Building, "id">, { minutes = [], ...fields }: MeetingOptions = {}) {
  const meeting = await prisma.meeting.create({
    data: { title: "General meeting", startsAt: new Date("2027-01-12T00:00:00Z"), calledByRole: "tenant_rep", ...fields, buildingId: building.id, mode: await modeOf(building.id) },
  });
  for (const body of minutes) await prisma.meetingMinutes.create({ data: { meetingId: meeting.id, body, publishedByRole: "tenant_rep" } });
  return meeting;
}

type MotionOptions = Partial<{ title: string; body: string; anonymous: boolean; meetingId: string; quorumPercent: number; majorityRule: Majority }>;

export async function createDraft(building: Pick<Building, "id">, fields: MotionOptions = {}) {
  const { title = "Hire a lawyer", body, anonymous, meetingId } = fields;
  return prisma.motion.create({ data: { title, body, anonymous, meetingId, buildingId: building.id, mode: await modeOf(building.id) } });
}

type Voter = { unit: Pick<Unit, "id" | "label" | "qrTokenCreatedAt">; weight?: string };

/** A motion that is open for voting, with `voters` on its list. */
export async function createOpenMotion(building: Pick<Building, "id">, voters: Voter[], fields: MotionOptions = {}) {
  const motion = await createDraft(building, fields);
  await prisma.motionSeat.createMany({
    data: voters.map(({ unit, weight = "1" }) => ({ motionId: motion.id, unitId: unit.id, unitLabel: unit.label, accountSince: unit.qrTokenCreatedAt, weight })),
  });
  if (motion.anonymous) await prisma.motionTally.create({ data: { motionId: motion.id } });
  return prisma.motion.update({
    where: { id: motion.id },
    data: {
      status: "open",
      openedAt: new Date(),
      openedByRole: "tenant_rep",
      quorumPercent: fields.quorumPercent ?? 50,
      majorityRule: fields.majorityRule ?? "more_than_half",
      eligibleUnits: voters.length,
      eligibleWeight: voters.reduce((total, { weight = "1" }) => total + Number(weight), 0).toFixed(4),
    },
  });
}

/** Casts a roll-call vote directly. */
export async function castDirectly(motionId: string, unit: Pick<Unit, "id">, choice: Choice) {
  const seat = await prisma.motionSeat.findUniqueOrThrow({ where: { motionId_unitId: { motionId, unitId: unit.id } } });
  return prisma.motionVote.create({ data: { seatId: seat.id, choice } });
}

export const createOffice = (unit: Pick<Unit, "id" | "buildingId" | "qrTokenCreatedAt">, office: "president" | "vice_president" | "secretary" | "treasurer" = "president") =>
  prisma.officeHolder.create({ data: { buildingId: unit.buildingId, office, unitId: unit.id, ownerSince: unit.qrTokenCreatedAt, electedOn: new Date("2026-11-01T00:00:00Z") } });

export const createCommittee = (building: Pick<Building, "id">, name = "Maintenance", units: Pick<Unit, "id" | "qrTokenCreatedAt">[] = []) =>
  prisma.committee.create({ data: { buildingId: building.id, name, seats: { create: units.map((unit) => ({ unitId: unit.id, ownerSince: unit.qrTokenCreatedAt })) } } });

/** What a unit's vote weighs: shares, a percent, or both. */
export const createWeight = (unit: Pick<Unit, "id">, weight: { shares?: number; percent?: string }) => prisma.unitWeight.create({ data: { unitId: unit.id, ...weight } });

export const createFigure = (building: Pick<Building, "id">, fields: Partial<{ kind: Figure; year: number; name: string; plannedCents: bigint | null; actualCents: bigint | null; updatedByRole: string }> = {}) =>
  prisma.financialFigure.create({ data: { kind: "income", year: 2027, name: "Maintenance", plannedCents: BigInt(100_000), updatedByRole: "Board Member", ...fields, buildingId: building.id } });
