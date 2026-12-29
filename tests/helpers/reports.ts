import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

// Rows for the tests of sent reports (src/lib/reports.ts), next to ./factories.

let sequence = 0;

/**
 * A report that was sent from `buildingId`. Pass `unitId` for a unit's report, or `adminId`
 * and `senderRole` for an admin's. Every call gets its own recipient and subject.
 */
export function createReport(buildingId: string, overrides: Partial<Prisma.ReportUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.report.create({
    data: {
      buildingId,
      recipient: `management-${n}@example.test`,
      subject: `Report ${n}`,
      message: `Message of report ${n}`,
      ...overrides,
    },
  });
}

export function createReportThread(buildingId: string, title: string) {
  return prisma.reportThread.create({ data: { buildingId, title } });
}
