import type { Prisma } from "@/generated/prisma/client";
import { appStrings as englishStrings } from "@/i18n/strings";
import { sessionBuildingId, type SessionData } from "./auth";
import { prisma } from "./db";
import type { AppStrings } from "./get-app-strings";
import { can, onTenantSide, stampedRole } from "./permissions";
import { accountStart, postVisibilityWhere, type PostViewer } from "./post-filters";

// The audit log: what an admin did, when, and in which role. Tenants read it to check what
// the admins of their building do with their posts, so it has two rules.
//
// 1. An entry is written with the action it describes, or neither happens. Routes do not
//    write to the table: they do their work inside audited(), which hands them `record`.
// 2. An entry tells a reader nothing the post visibility rule hides from them. It holds no
//    title, body, name or address. Its details are for every reader of the building's log,
//    or, when `restricted`, for the unit it concerns, the tenant rep and a system admin.
//    "The unit it concerns" is an account, not an apartment: a household that registers
//    the unit after its door code was rotated is not given what was recorded for the
//    household before it.
//
// Nothing here updates or deletes an entry, and the database refuses both.

type Session = NonNullable<SessionData>;
type AdminSession = Extract<Session, { type: "admin" }>;

type KindOf<Key> = Key extends `audit_kind_${infer Kind}` ? Kind : never;

/**
 * Every kind of entry. There is no list to keep: a kind exists when the app's strings have
 * its wording, "audit_kind_<kind>", which every reader of the log is shown. A phase puts
 * that string in its own file under src/i18n/app/ (see src/i18n/strings.ts).
 */
export type AuditKind = KindOf<keyof AppStrings>;

/**
 * One value of an entry's detail line: text as someone typed it (a section's name), a code
 * that is worded by the string "audit_value_<code>" (a status, a role), or a unit's label.
 */
export type AuditValue = string | { code: string } | { unit: string };

export type AuditDetails = Record<string, AuditValue>;

/**
 * A role as a value of a detail line, from how it is written in a record (roleStamp() in
 * permissions.ts): a built-in role is a code, worded by "audit_value_<key>"; a defined role
 * is the name it had, as text. No role at all is the code "unknown".
 */
export function roleValue(stamp: string | null | undefined): AuditValue {
  const { key, name } = stampedRole(stamp ?? "");
  return key ? { code: key } : name || { code: stamp || "unknown" };
}

type EntryAboutPost = {
  kind: AuditKind;
  /**
   * The post acted on, or the post under the comment acted on. The building, the author's
   * unit and who may see the details are read from it, so record before deleting it.
   * `details.author` is filled in.
   */
  postId: string;
  subjectId?: string;
  details?: AuditDetails;
};

type EntryAboutBuilding = {
  kind: AuditKind;
  /** The building of the thing acted on, read from that row. Null: it belongs to no building. */
  buildingId: string | null;
  /**
   * The unit the entry concerns. Its tenants see the details even when they are restricted.
   * About something a unit's account wrote or sent, name the unit only while that account
   * lasts: ask the thing's own rule whether the unit, as it is now, is shown it.
   */
  unitId?: string;
  /** True when the details would tell other units what they are not told elsewhere. */
  restricted?: boolean;
  /** The id of the row acted on. Stored for whoever reads the table itself; never shown. */
  subjectId?: string;
  details?: AuditDetails;
};

export type AuditEntry = EntryAboutPost | EntryAboutBuilding;

export type RecordAuditEntry = (entry: AuditEntry) => Promise<void>;

/**
 * Does an admin's action and records it, in one transaction: if the entry cannot be
 * written the action is undone, and an action that fails leaves no entry.
 *
 *   await audited(session, async (tx, record) => {
 *     await record({ kind: "post_deleted", postId: id });
 *     await tx.post.delete({ where: { id } });
 *   });
 *
 * Make every change through `tx`. Call `record` once for each thing that changed, and not
 * at all when nothing did. The actor and their role are taken from the session: the role
 * as roleStamp() writes it, the key of a built-in role or the name a defined role has now.
 * An entry is never changed, so it goes on saying that after the role is renamed or removed.
 */
export function audited<Result>(
  session: AdminSession,
  work: (tx: Prisma.TransactionClient, record: RecordAuditEntry) => Promise<Result>,
): Promise<Result> {
  return prisma.$transaction((tx) => work(tx, (entry) => writeEntry(tx, session, entry)));
}

// Stands for every unit except a post's author when asking who a post is open to.
const ANOTHER_UNIT = "another-unit";

async function writeEntry(tx: Prisma.TransactionClient, session: AdminSession, entry: AuditEntry) {
  if (session?.type !== "admin") {
    throw new Error("[audit] Only an admin's action is recorded: pass the admin's session.");
  }

  const subject = "postId" in entry ? await postSubject(tx, session, entry) : buildingSubject(session, entry);

  await tx.auditLogEntry.create({
    data: {
      kind: entry.kind,
      actorRole: session.role,
      actorId: session.adminId,
      subjectId: entry.subjectId,
      ...subject,
    },
  });
}

/** What an entry about a post takes from the post: its building, its author, and who may see the details. */
async function postSubject(tx: Prisma.TransactionClient, session: AdminSession, entry: EntryAboutPost) {
  // Through the visibility rule: an admin cannot record anything about a post it may not see.
  const post = await tx.post.findFirst({
    where: { AND: [{ id: entry.postId }, postVisibilityWhere(session)] },
    select: { buildingId: true, unitId: true, unit: { select: { label: true, qrTokenCreatedAt: true } }, authorRole: true },
  });
  if (!post) {
    throw new Error(`[audit] "${entry.kind}": the post is not there for this admin. Record the entry before deleting the post.`);
  }
  const opens = (unit: PostViewer) => tx.post.count({ where: { AND: [{ id: entry.postId }, postVisibilityWhere(unit)] } });

  // The rule itself says whether the rest of the building could open this post. When it
  // says no (an admin-only post today, whatever else it hides later), the details are
  // restricted. An admin cannot open a draft or a post to named units, so none is recorded.
  // "Any other unit" has had its door code since before every post: the question is what a
  // unit that wrote nothing here and is named nowhere is shown, and no date may narrow that.
  const anyOtherUnit = { type: "unit", unitId: ANOTHER_UNIT, buildingId: post.buildingId, since: new Date(0) } as const;
  const openToTheBuilding = await opens(anyOtherUnit);

  // The unit concerned is the author's, for as long as the account that wrote the post
  // lasts. After a rotated door code the unit is another household's, which the rule no
  // longer shows this post unless the whole building reads it: the entry then names no
  // unit, and its restricted details stay with the tenant side's admins.
  const authorNow = post.unitId && post.unit ? ({ type: "unit", unitId: post.unitId, buildingId: post.buildingId, since: post.unit.qrTokenCreatedAt } as const) : null;
  const stillTheAuthors = authorNow !== null && (await opens(authorNow)) > 0;

  // An admin's post is signed with the role its author had when it was written.
  const author: AuditValue = post.unit ? { unit: post.unit.label } : roleValue(post.authorRole);

  return {
    buildingId: post.buildingId,
    postId: entry.postId,
    unitId: stillTheAuthors ? post.unitId : null,
    restricted: openToTheBuilding === 0,
    details: { ...entry.details, author },
  };
}

function buildingSubject(session: AdminSession, entry: EntryAboutBuilding) {
  // An admin acts in the building it has a role in and nowhere else. A system admin's
  // routes name the building themselves (the one entered, the one just onboarded).
  if (!can(session, "manage_buildings") && entry.buildingId !== session.buildingId) {
    throw new Error(`[audit] "${entry.kind}": the entry names a building other than this admin's own.`);
  }
  return {
    buildingId: entry.buildingId,
    unitId: entry.unitId,
    restricted: entry.restricted ?? false,
    details: entry.details ?? {},
  };
}

// ─── Reading ─────────────────────────────────────────────

/**
 * Who may read the log: the tenant side of a building, its units and its admins on that
 * side. The management side represents the landlord and is shown none of it, whatever a
 * role there is said to hold, and neither is a viewer whose side is missing or unknown.
 */
export function canReadAuditLog(viewer: Session): boolean {
  if (viewer.type === "unit") return true;
  return onTenantSide(viewer);
}

export const AUDIT_PAGE_SIZE = 50;

/** One entry as one reader is shown it. Which admin account acted is not in it, for anyone. */
export type AuditLine = {
  id: string;
  at: Date;
  kind: string;
  actorRole: string;
  /** Null when this reader is told only that it happened. */
  details: AuditDetails | null;
  /** The post it is about, when this reader may open that post now. */
  post: { id: string; title: string; titleEn: string | null; language: string } | null;
};

/**
 * A page of the log of the building `viewer` is in, newest first, or null for a viewer who
 * may not read it. A system admin who has entered no building reads the entries that belong
 * to no building, never those of every building.
 */
export async function readAuditLog(viewer: Session, page = 1): Promise<{ lines: AuditLine[]; hasMore: boolean } | null> {
  if (!canReadAuditLog(viewer)) return null;
  const buildingId = sessionBuildingId(viewer) ?? null;
  // The details of a restricted entry are for an admin whose role holds "audit_details":
  // the tenant rep, a system admin. An admin on the tenant side without it reads the log as
  // a unit that the entry does not concern does.
  const tenantSideAdmin = can(viewer, "audit_details");
  if (buildingId === null && !can(viewer, "manage_buildings")) return null;
  // A unit is "the unit concerned" by what was recorded since its door code was issued:
  // the entries before that concern the household that had the unit then.
  const since = viewer.type === "unit" ? accountStart(viewer) : null;

  // An entry about a board's closed session says that there was one. It is for whoever may
  // read the session and is not among anyone else's lines, so that no gap or page shows it.
  const kinds = can(viewer, "board") ? {} : { NOT: { kind: { startsWith: "closed_session_" } } };

  // actorId and subjectId are left in the table: no reader is given either.
  const rows = await prisma.auditLogEntry.findMany({
    where: { buildingId, ...kinds },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * AUDIT_PAGE_SIZE,
    take: AUDIT_PAGE_SIZE + 1,
    select: { id: true, createdAt: true, kind: true, actorRole: true, postId: true, unitId: true, restricted: true, details: true },
  });
  const shown = rows.slice(0, AUDIT_PAGE_SIZE);

  // Titles are not kept in the log. They are read from the posts, through the visibility
  // rule: a post that is gone, or that this reader may not open, has none.
  const postIds = [...new Set(shown.flatMap((row) => (row.postId ? [row.postId] : [])))];
  const openPosts = postIds.length
    ? await prisma.post.findMany({
        where: { AND: [{ id: { in: postIds } }, postVisibilityWhere(viewer)] },
        select: { id: true, title: true, titleEn: true, language: true },
      })
    : [];
  const openPost = new Map(openPosts.map((post) => [post.id, post]));

  const lines = shown.map((row): AuditLine => {
    const post = (row.postId && openPost.get(row.postId)) || null;
    const ownUnit = viewer.type === "unit" && row.unitId === viewer.unitId && since !== null && row.createdAt >= since;
    const seesDetails = !row.restricted || tenantSideAdmin || ownUnit || post !== null;
    return {
      id: row.id,
      at: row.createdAt,
      kind: row.kind,
      actorRole: row.actorRole,
      details: seesDetails ? storedDetails(row.details) : null,
      post,
    };
  });

  return { lines, hasMore: rows.length > AUDIT_PAGE_SIZE };
}

function storedDetails(json: unknown): AuditDetails {
  const details: AuditDetails = {};
  if (json === null || typeof json !== "object" || Array.isArray(json)) return details;
  for (const [name, value] of Object.entries(json)) {
    if (typeof value === "string") details[name] = value;
    else if (value !== null && typeof value === "object") {
      const { code, unit } = value as { code?: unknown; unit?: unknown };
      if (typeof unit === "string") details[name] = { unit };
      else if (typeof code === "string") details[name] = { code };
    }
  }
  return details;
}

// ─── Wording ─────────────────────────────────────────────

type Strings = Partial<Record<string, string>>;

function valueText(value: AuditValue, strings: Strings): string {
  if (typeof value === "string") return value;
  if ("unit" in value) return [strings.common_unit, value.unit].filter(Boolean).join(" ");
  return strings[`audit_value_${value.code}`] ?? value.code;
}

/** `template` with every {name} replaced by its value, or null if it has a name `details` lacks. */
function filled(template: string | undefined, details: AuditDetails, strings: Strings): string | null {
  if (!template) return null;
  let complete = true;
  const line = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (!Object.hasOwn(details, name)) {
      complete = false;
      return "";
    }
    return valueText(details[name], strings);
  });
  return complete ? line : null;
}

/**
 * The words for one line, from the app's strings in the reader's language: who (a role),
 * what happened, and the detail line if this reader is shown one. A translated detail line
 * that has lost or renamed one of its {names} gives way to the English one, so the reader
 * is told in English rather than not at all.
 */
export function auditWording(line: AuditLine, strings: Strings): { actor: string; action: string; detail: string | null } {
  const actor = valueText({ code: line.actorRole }, strings);
  const action = strings[`audit_kind_${line.kind}`] ?? strings.audit_unknown_kind ?? line.kind;
  if (!line.details) return { actor, action, detail: null };

  const key = `audit_detail_${line.kind}`;
  const detail = filled(strings[key], line.details, strings) ?? filled((englishStrings as Strings)[key], line.details, strings);
  return { actor, action, detail };
}

/** A moment as someone in New York reads it, whatever time zone the server keeps. */
export function newYorkTime(at: Date, lang: string): string {
  // English when Node has no dates for the language (Haitian Creole), wherever the server runs.
  return new Intl.DateTimeFormat([lang, "en"], {
    timeZone: "America/New_York",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}

// ─── One post's history ──────────────────────────────────

// What the print of a post lists as its recorded history. A kind added later is left out
// until it is added here: it may record something the print must not say.
const POST_HISTORY_KINDS: AuditKind[] = ["post_status_changed", "post_pinned", "post_unpinned", "comment_deleted"];

/**
 * What the admins did to one post, oldest first: the lines of its building's log that are
 * about it. Null unless `viewer` may read that log (canReadAuditLog(), inside the building)
 * and may open the post now, which is also who gets the print view of a post. Whoever may
 * open the post is shown the details of its lines, as on the log's own page.
 */
export async function readPostHistory(viewer: Session, postId: string): Promise<AuditLine[] | null> {
  // Prisma drops an undefined filter, which would turn this into "any post I may see".
  if (!canReadAuditLog(viewer) || typeof postId !== "string" || !postId) return null;
  const buildingId = sessionBuildingId(viewer);
  if (!buildingId) return null;

  const post = await prisma.post.findFirst({
    where: { AND: [{ id: postId, buildingId }, postVisibilityWhere(viewer)] },
    select: { id: true, title: true, titleEn: true, language: true },
  });
  if (!post) return null;

  // actorId and subjectId are left in the table: no reader is given either.
  const rows = await prisma.auditLogEntry.findMany({
    where: { buildingId, postId, kind: { in: POST_HISTORY_KINDS } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, createdAt: true, kind: true, actorRole: true, details: true },
  });
  return rows.map((row) => ({ id: row.id, at: row.createdAt, kind: row.kind, actorRole: row.actorRole, details: storedDetails(row.details), post }));
}
