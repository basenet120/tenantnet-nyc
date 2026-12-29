import { randomBytes } from "crypto";
import type { Prisma, RecordType } from "@/generated/prisma/client";
import { audited } from "./audit-log";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { NO_ROLE, can, viewerFor } from "./permissions";
import { postVisibilityWhere } from "./post-filters";

// A building's public page: what anyone on the internet, the landlord and their lawyer
// included, is told about a building whose tenant rep opened one. This file decides all of
// it. The page and its preview draw the object made here and read nothing else.
//
// 1. CLOSED BY DEFAULT. A building has a page while buildings.public_slug is set. That is
//    asked of the database for every request, of the building and of every building it is
//    listed with, so closing a page takes effect on the next request.
// 2. ONLY WHAT MANAGEMENT COULD COUNT ALREADY. A number is counted through the post rule,
//    as an admin on the management side with no permission at all. A post for the tenant
//    rep, a post to chosen units, a draft and anything in a tenant-only section move
//    nothing. How organized the building is (who has registered, reports, documents, who
//    signs in) is never read here.
// 3. NO NUMBER THAT POINTS AT A HOUSEHOLD. A number below MIN_SHOWN is not shown, zero
//    included, and a building with fewer apartments than that has no page. No total or
//    average is given: with it, a number that is not shown could be worked out.
// 4. NO SIGN OF WHEN A TENANT POSTED. A post is counted from the day after it was posted,
//    New York time, and no date but the month is on the page.

type Session = NonNullable<SessionData>;
type AdminSession = Extract<Session, { type: "admin" }>;

/** The smallest number shown, and the fewest apartments a building with a page has. */
export const MIN_SHOWN = 5;

/** How many other buildings one page is compared with, at most. */
export const MAX_COMPARED = 50;

/** Opening and closing the page, for each admin account. */
export const PUBLIC_PAGE_RATE_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 };

/** A number as the page has it. Null: it is below MIN_SHOWN, and may be zero. */
export type PublicCount = number | null;

/** A type of city record the page links to. Never "custom": somebody typed those. */
export type PublicRecordType = Exclude<RecordType, "custom">;

export type ComparedBuilding = {
  /** Null for the building whose page this is. */
  slug: string | null;
  name: string;
  units: number;
  open: PublicCount;
  /** Open issues for every 10 apartments. Null when the number itself is not shown. */
  openPerTen: number | null;
};

/** Everything a visitor of a public page is told. Nothing else reaches the page. */
export type PublicPage = {
  name: string;
  address: string;
  borough: string;
  zip: string;
  units: number;
  open: PublicCount;
  fixedThisMonth: PublicCount;
  /** When the present month began, for the page to name the month. */
  month: Date;
  records: { type: PublicRecordType; url: string }[];
  /** This building and the others, by name. Empty when there is no other. */
  compared: ComparedBuilding[];
};

const HAS_A_PAGE = { publicSlug: { not: null }, totalUnits: { gte: MIN_SHOWN } } satisfies Prisma.BuildingWhereInput;

// The id is for the queries below and does not leave this file.
const PUBLIC_COLUMNS = { id: true, name: true, address: true, borough: true, zip: true, totalUnits: true } satisfies Prisma.BuildingSelect;
type PublicBuilding = Prisma.BuildingGetPayload<{ select: typeof PUBLIC_COLUMNS }>;

// ─── Reading ─────────────────────────────────────────────

/**
 * The page at /building/<slug>, or null when there is none: never opened, closed again and
 * never there are one answer, because it is one question.
 */
export async function readPublicPage(slug: unknown): Promise<PublicPage | null> {
  // Text that was never an address of ours is not looked up.
  if (typeof slug !== "string" || slug.length > 120 || !/^[a-z0-9-]+$/.test(slug)) return null;
  const building = await prisma.building.findFirst({ where: { AND: [{ publicSlug: slug }, HAS_A_PAGE] }, select: PUBLIC_COLUMNS });
  return building && publicPageOf(building);
}

export type PublicPageSettings = {
  /** Where the page is, or null while it is closed. */
  slug: string | null;
  /** The building has too few apartments for a page. */
  tooSmall: boolean;
  /** The name other buildings are matched by, as it is recorded, or null when they are not. Never on the page itself. */
  managementCompany: string | null;
  /** What is public now or, while the page is closed, exactly what would be. */
  page: PublicPage;
};

/**
 * The page of the building the session is in, for whoever may open and close it, or null.
 * A system admin who has entered no building has none: there is no page of every building.
 */
export async function readPublicPageSettings(session: Session): Promise<PublicPageSettings | null> {
  if (session.type !== "admin" || !can(session, "public_page") || !session.buildingId) return null;
  const building = await prisma.building.findUnique({
    where: { id: session.buildingId },
    select: { ...PUBLIC_COLUMNS, publicSlug: true, managementCompany: true },
  });
  if (!building) return null;
  return {
    slug: building.publicSlug,
    tooSmall: building.totalUnits < MIN_SHOWN,
    managementCompany: namesACompany(building.managementCompany) ? building.managementCompany : null,
    page: await publicPageOf(building),
  };
}

async function publicPageOf(building: PublicBuilding): Promise<PublicPage> {
  const now = new Date();
  const [records, others] = await Promise.all([publicRecords(building.id), sameCompany(building.id)]);
  const counts = await countsOf([building.id, ...others.map((other) => other.id)], now);
  const own = counts.get(building.id)!;

  const listed = (slug: string | null, { id, name, totalUnits }: Pick<PublicBuilding, "id" | "name" | "totalUnits">): ComparedBuilding => {
    const { open } = counts.get(id)!;
    return { slug, name, units: totalUnits, open, openPerTen: open === null ? null : Math.round((open / totalUnits) * 100) / 10 };
  };
  const compared = others.length ? [listed(null, building), ...others.map((other) => listed(other.publicSlug, other))] : [];

  return {
    name: building.name,
    address: building.address,
    borough: building.borough,
    zip: building.zip,
    units: building.totalUnits,
    open: own.open,
    fixedThisMonth: own.fixedThisMonth,
    month: newYorkStart("month", now),
    records,
    compared: compared.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
  };
}

// ─── The numbers ─────────────────────────────────────────

/**
 * The issues that are counted: written by a unit, in a section that tracks issues, open to
 * the whole building, management included. The post rule says the last; this adds no rule
 * of its own to who may see what.
 */
function countedIssues(buildingId: string, now: Date): Prisma.PostWhereInput {
  const leastPrivileged = viewerFor(NO_ROLE, buildingId);
  return {
    AND: [
      postVisibilityWhere(leastPrivileged),
      { unitId: { not: null }, section: { hasIssueTracking: true }, createdAt: { lt: newYorkStart("day", now) } },
    ],
  };
}

type Counts = { open: PublicCount; fixedThisMonth: PublicCount };

// The numbers of a building are counted at most once a minute, however often its page is
// asked for. Only numbers are kept, never whether a page is open.
const KEEP_MS = 60 * 1000;
const kept = new Map<string, { until: number; month: number; counts: Counts }>();

async function countsOf(buildingIds: string[], now: Date): Promise<Map<string, Counts>> {
  // Not across the first of a month: the page names the month, and last month's number is not this one's.
  const month = newYorkStart("month", now).getTime();
  const stale = buildingIds.filter((id) => !((kept.get(id)?.until ?? 0) > now.getTime() && kept.get(id)?.month === month));
  if (stale.length) {
    for (const [id, counts] of await countIssues(stale, now)) kept.set(id, { until: now.getTime() + KEEP_MS, month, counts });
  }
  return new Map(buildingIds.map((id) => [id, kept.get(id)!.counts]));
}

async function countIssues(buildingIds: string[], now: Date): Promise<Map<string, Counts>> {
  // When an issue was marked fixed is in the admin log and nowhere else. One that is fixed
  // now, and whose status changed this month, was marked fixed this month: that was its
  // last change. Which posts may be counted is asked of the post rule, like everything else.
  const changed = await prisma.auditLogEntry.findMany({
    where: {
      buildingId: { in: buildingIds },
      kind: "post_status_changed",
      createdAt: { gte: newYorkStart("month", now) },
    },
    select: { postId: true },
  });
  const changedIds = changed.flatMap((entry) => entry.postId ?? []);

  const counted: Prisma.PostWhereInput = { OR: buildingIds.map((id) => countedIssues(id, now)) };
  const [open, fixed] = await Promise.all([
    prisma.post.groupBy({ by: ["buildingId"], where: { AND: [counted, { status: { in: ["reported", "acknowledged", "unresolved"] } }] }, _count: true }),
    prisma.post.groupBy({ by: ["buildingId"], where: { AND: [counted, { status: "fixed", id: { in: changedIds } }] }, _count: true }),
  ]);
  const shown = (rows: typeof open, buildingId: string): PublicCount => {
    const count = rows.find((row) => row.buildingId === buildingId)?._count ?? 0;
    return count < MIN_SHOWN ? null : count;
  };
  return new Map(buildingIds.map((id) => [id, { open: shown(open, id), fixedThisMonth: shown(fixed, id) }]));
}

/** The moment the present day or month began in New York, whatever zone the server keeps. */
export function newYorkStart(of: "day" | "month", now: Date): Date {
  const inNewYork = (at: Date) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" }).formatToParts(at);
    const part = (type: string) => Number(parts.find((each) => each.type === type)!.value);
    return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour") };
  };
  const { year, month, day } = inNewYork(now);
  // Midnight in New York is 4:00 UTC in summer and 5:00 UTC in winter.
  const at = (utcHour: number) => new Date(Date.UTC(year, month - 1, of === "month" ? 1 : day, utcHour));
  return inNewYork(at(4)).hour === 0 ? at(4) : at(5);
}

// ─── City records ────────────────────────────────────────

/** The links to city records this app made for the building: none that somebody typed, and none that leads anywhere but to the city. */
async function publicRecords(buildingId: string): Promise<PublicPage["records"]> {
  const rows = await prisma.buildingRecord.findMany({
    where: { buildingId, autoGenerated: true, recordType: { not: "custom" } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    distinct: ["recordType"],
    select: { recordType: true, url: true },
  });
  return rows.flatMap(({ recordType, url }) => (isCityLink(url) && recordType !== "custom" ? [{ type: recordType, url }] : []));
}

/** Whether `url` is an https address on nyc.gov or a host under it. */
export function isCityLink(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname, username, password, port } = new URL(url);
  return protocol === "https:" && (hostname === "nyc.gov" || hostname.endsWith(".nyc.gov")) && !username && !password && !port;
}

// ─── Other buildings of the same management company ───────

// What people write where a building has no company, or its name is not known: two buildings
// that both say one of these have nothing in common.
const NOT_A_COMPANY = ["n/a", "na", "n.a.", "none", "no", "unknown", "not known", "tbd", "self", "self-managed", "self managed", "owner", "landlord", "management", "private", "-", "--", "?", "."];

/** Whether text recorded as the management company is one, as the query below decides it. */
function namesACompany(text: string | null): boolean {
  const name = (text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return name !== "" && !NOT_A_COMPANY.includes(name);
}

/**
 * The other buildings recorded with the same management company that have a page of their
 * own open. The company is text somebody typed: two names are the same when they differ in
 * letter case and spacing at most. A match that is missed is a pity; two landlords wrongly
 * put together is a false statement in public. A building without a page is not read.
 */
function sameCompany(buildingId: string) {
  return prisma.$queryRaw<{ id: string; publicSlug: string; name: string; totalUnits: number }[]>`
    WITH named AS (
      SELECT "id", "name", "total_units", "public_slug",
             btrim(regexp_replace(lower("management_company"), '[[:space:]]+', ' ', 'g')) AS "company"
      FROM "buildings"
      WHERE "management_company" IS NOT NULL
    )
    SELECT other."id", other."public_slug" AS "publicSlug", other."name", other."total_units" AS "totalUnits"
    FROM named AS own
    JOIN named AS other ON other."company" = own."company" AND other."id" <> own."id"
    WHERE own."id" = ${buildingId}
      AND own."company" <> '' AND own."company" <> ALL (${NOT_A_COMPANY}::text[])
      AND other."public_slug" IS NOT NULL AND other."total_units" >= ${MIN_SHOWN}
    ORDER BY other."name", other."id"
    LIMIT ${MAX_COMPARED}`;
}

// ─── Opening and closing ─────────────────────────────────

/** The address of a building's page, from its street address: the same one when it is opened again. */
export function publicSlugFor({ address, zip }: { address: string; zip: string }): string {
  const words = `${address} ${zip}`
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  return words.slice(0, 90).replace(/^-+|-+$/g, "") || "building";
}

/**
 * Opens or closes the public page of the building the admin is in, and records it in the
 * building's log. Doing what is done already changes and records nothing. Gives the address
 * of the page, null when it is closed, or "too small".
 */
export async function setPublicPage(session: AdminSession & { buildingId: string }, open: boolean): Promise<{ slug: string | null } | "too small"> {
  const { buildingId } = session;

  if (!open) {
    await audited(session, async (tx, record) => {
      const { count } = await tx.building.updateMany({ where: { id: buildingId, publicSlug: { not: null } }, data: { publicSlug: null } });
      if (count) await record({ kind: "public_page_closed", buildingId });
    });
    return { slug: null };
  }

  const building = await prisma.building.findUniqueOrThrow({ where: { id: buildingId }, select: { address: true, zip: true, totalUnits: true } });
  if (building.totalUnits < MIN_SHOWN) return "too small";

  const openAt = (slug: string) =>
    audited(session, async (tx, record) => {
      const { count } = await tx.building.updateMany({ where: { id: buildingId, publicSlug: null }, data: { publicSlug: slug } });
      if (count) await record({ kind: "public_page_opened", buildingId });
      return tx.building.findUniqueOrThrow({ where: { id: buildingId }, select: { publicSlug: true } });
    });
  const slug = publicSlugFor(building);
  try {
    return { slug: (await openAt(slug)).publicSlug };
  } catch (error) {
    if ((error as { code?: string }).code !== "P2002") throw error;
    // Another building has the address: the same street address was onboarded twice.
    return { slug: (await openAt(`${slug}-${randomBytes(4).toString("hex")}`)).publicSlug };
  }
}
