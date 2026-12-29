import { prisma } from "./db";
import { Refused, figureWhere, textOf } from "./governance";
import { FIGURE_KINDS, GOVERNANCE_LIMITS, isOneOf, type Figure } from "./governance-limits";
import type { PostViewer } from "./post-filters";

// The figures of a co-op or a condo: budget lines, reserves and special assessments, each a
// line with a planned and an actual amount for a year. They are typed in by hand by whoever
// holds "board"; nothing is imported and nothing is worked out but sums. Money is whole
// cents, everywhere.

/** An amount as it was typed, in cents: "1,234.50" is 123450. Empty: none. */
export function typedCents(value: unknown): bigint | null {
  if (value === "" || value === null || value === undefined) return null;
  const digits = typeof value === "string" && /^\$?(\d{1,3}(?:,\d{3})+|\d{1,10})(?:\.(\d{1,2}))?$/.exec(value.trim());
  const cents = digits ? BigInt(digits[1].replaceAll(",", "") + (digits[2] ?? "").padEnd(2, "0")) : null;
  if (cents === null || cents > BigInt(GOVERNANCE_LIMITS.figureCents)) throw new Refused("An amount is in dollars and cents, like 1234.50, up to a billion");
  return cents;
}

/** Cents as someone would type them again: "1234.50". */
export function centsAsTyped(cents: bigint | null): string {
  if (cents === null) return "";
  const digits = cents.toString().padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** Cents as the reader's language writes dollars. */
export const dollars = (cents: bigint, lang: string): string =>
  new Intl.NumberFormat([lang, "en"], { style: "currency", currency: "USD" }).format(centsAsTyped(cents) as unknown as number);

/** The sum of each column, or null for a column in which nothing is entered. */
export function totalOf(lines: Pick<FigureLine, "plannedCents" | "actualCents">[]): Pick<FigureLine, "plannedCents" | "actualCents"> {
  const column = (which: "plannedCents" | "actualCents") => lines.reduce<bigint | null>((total, line) => (line[which] === null ? total : (total ?? BigInt(0)) + line[which]), null);
  return { plannedCents: column("plannedCents"), actualCents: column("actualCents") };
}

/** What a request that adds or changes a line may store. */
export function figureInput(body: Record<string, unknown>) {
  const { kind, year } = body;
  const { min, max } = GOVERNANCE_LIMITS.figureYears;
  if (!isOneOf(FIGURE_KINDS, kind)) throw new Refused("Choose what kind of line this is");
  if (typeof year !== "number" || !Number.isInteger(year) || year < min || year > max) throw new Refused(`The year is a number from ${min} to ${max}`);
  const name = textOf(body.name, "A name", GOVERNANCE_LIMITS.figureName, { required: true });
  const [plannedCents, actualCents] = [typedCents(body.planned), typedCents(body.actual)];
  if (plannedCents === null && actualCents === null) throw new Refused("Enter a planned or an actual amount");
  return { kind, year, name, plannedCents, actualCents };
}

export type FigureLine = { id: string; kind: Figure; year: number; name: string; plannedCents: bigint | null; actualCents: bigint | null; updatedAt: Date; updatedByRole: string };

/** The lines `viewer` is shown, the newest year first. */
export function listFigures(viewer: PostViewer): Promise<FigureLine[]> {
  return prisma.financialFigure.findMany({
    where: figureWhere(viewer),
    orderBy: [{ year: "desc" }, { name: "asc" }, { id: "asc" }],
    select: { id: true, kind: true, year: true, name: true, plannedCents: true, actualCents: true, updatedAt: true, updatedByRole: true },
  });
}
