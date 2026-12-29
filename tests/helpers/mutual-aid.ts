import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

// Rows of phase B11: an entry in the skills directory and an entry in a building's list of
// local resources.

/**
 * The entry of `unit` in the skills directory, saved by the household that holds the unit
 * now. Pass `ownerSince` for an entry a household before it left behind.
 */
export function createSkillListing(
  unit: { id: string; buildingId: string; qrTokenCreatedAt: Date },
  overrides: Partial<Prisma.SkillListingUncheckedCreateInput> = {},
) {
  return prisma.skillListing.create({
    data: {
      buildingId: unit.buildingId,
      unitId: unit.id,
      ownerSince: unit.qrTokenCreatedAt,
      skills: ["repairs"],
      note: "",
      ...overrides,
    },
  });
}

let sequence = 0;

/** An entry in the list of local resources of `buildingId`. */
export function createLocalResource(buildingId: string, overrides: Partial<Prisma.LocalResourceUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.localResource.create({
    data: {
      buildingId,
      name: `Resource ${n}`,
      ...overrides,
    },
  });
}
