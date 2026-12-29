import type { Prisma, ReportStatus } from "@/generated/prisma/client";
import { audited, roleValue, type AuditValue, type RecordAuditEntry } from "./audit-log";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { can, type AdminViewer } from "./permissions";
import { accountStart } from "./post-filters";

// Sent reports: the emails tenants and the tenant rep send to management or a city agency
// from /send-report, kept from the moment they go out.
//
// 1. Who may see a report is one function, reportVisibilityWhere(): the unit that sent it,
//    and an admin whose role in the building holds "reports": the tenant rep, and a system
//    admin who has entered the building. Whoever may see a report may mark it. The
//    management side is the party the reports are about: no role on it can hold that
//    permission, and it is given no report, no count of reports and no sign that one was
//    sent. "The unit that sent it"
//    is the account that did: a household that registers the unit after its door code was
//    rotated is not shown what the household before it sent.
// 2. A report is evidence. Nothing here edits its text or deletes it, and the database
//    refuses a change to what was sent. Its status and its thread are all that change.

type Session = NonNullable<SessionData>;
type AdminSession = Extract<Session, { type: "admin" }>;

/**
 * Whoever is asking about reports. A session fits as it is. A unit says since when it has
 * had its door code (`since`, as in PostViewer): its reports are its account's.
 */
export type ReportViewer = { type: "unit"; unitId: string; buildingId: string; since: Date } | AdminViewer;

const NO_REPORTS: Prisma.ReportWhereInput = { id: { in: [] } };

// The class of a scanner or a link preview (AgentClass in report-tracking.ts). Its requests
// are kept and shown, and never counted as someone opening the email.
const AUTOMATED = "automated";

/** An admin who reads the building's reports: one whose role holds "reports", which only the tenant side can. */
function keepsTheInbox(viewer: ReportViewer): boolean {
  return can(viewer, "reports");
}

/** Whether reports exist at all for this kind of viewer: a unit, and an admin whose role holds "reports". */
export function canSeeReports(viewer: ReportViewer): boolean {
  return viewer.type === "unit" || keepsTheInbox(viewer);
}

/**
 * THE rule for which sent reports a viewer may see, building scope included. Every page and
 * route that reads a report, or anything that hangs off one (its timeline, its thread, a
 * count), filters through it. Combine it with other conditions through AND.
 *
 * - A unit sees the reports it sent since its door code was issued: the sender is the
 *   household, and a rotated door code is a new household's. The tenant rep keeps them all.
 * - An admin whose role holds "reports" (the tenant rep) sees every report of its building.
 * - A system admin sees those of the building it has entered, and with none entered, none:
 *   entering a building is recorded, reading every building's reports at once would not be.
 * - An admin on the management side sees none, whatever its role is said to hold, and
 *   neither does an admin on the tenant side without the permission.
 */
export function reportVisibilityWhere(viewer: ReportViewer): Prisma.ReportWhereInput {
  if (viewer.type === "unit") {
    const since = accountStart(viewer);
    return since ? { buildingId: viewer.buildingId, unitId: viewer.unitId, createdAt: { gte: since } } : NO_REPORTS;
  }
  if (typeof viewer.buildingId !== "string" || !viewer.buildingId || !keepsTheInbox(viewer)) return NO_REPORTS;
  return { buildingId: viewer.buildingId };
}

// ─── Reading ─────────────────────────────────────────────

/**
 * Who sent a report: a unit by its label, an admin by the role it had, as roleStamp() in
 * permissions.ts wrote it then. Null: nothing is left to say.
 */
export type ReportSender = { unit: string } | { role: string } | null;

export type ReportThreadName = { id: string; title: string };

export type ReportSummary = {
  id: string;
  createdAt: Date;
  subject: string;
  recipient: string;
  status: ReportStatus;
  sender: ReportSender;
  /** The thread the tenant rep put it in. Always null for a unit: threads hold other senders' reports. */
  thread: ReportThreadName | null;
};

/** One line of a report's timeline, oldest first. */
export type TimelineEntry =
  | { kind: "sent"; at: Date }
  /** Marked by hand. `by` is "unit" for the sender's household, or the admin's role. */
  | { kind: "status"; at: Date; from: ReportStatus; to: ReportStatus; by: string }
  /** The tracking image in the recipient's copy was loaded. `agent` is an AgentClass. */
  | { kind: "open"; at: Date; region: string | null; agent: string }
  /** A link in the recipient's copy was followed: `url` is where it led. */
  | { kind: "click"; at: Date; region: string | null; agent: string; url: string };

export type ReportView = ReportSummary & {
  message: string;
  /** Who was sent a copy. */
  copies: { sender: boolean; tenantRep: boolean };
  /** Whether the recipient's copy carried a tracking image. */
  tracked: boolean;
  timeline: TimelineEntry[];
  /**
   * The opens and followed links that were not a machine's (a scanner, a link preview).
   * Even these show that the email was loaded, not who read it: see AgentClass.
   */
  opens: { count: number; first: Date | null; last: Date | null; clicks: number };
};

const SUMMARY = {
  id: true,
  createdAt: true,
  subject: true,
  recipient: true,
  status: true,
  senderRole: true,
  threadId: true,
  // Never the whole unit row: the label is all a report shows of its sender.
  unit: { select: { label: true } },
} satisfies Prisma.ReportSelect;

function senderOf(report: { unit: { label: string } | null; senderRole: string | null }): ReportSender {
  if (report.unit) return { unit: report.unit.label };
  return report.senderRole ? { role: report.senderRole } : null;
}

/** The most reports the list shows. A building's whole history is far below it. */
export const REPORT_LIST_LIMIT = 500;

/**
 * The reports `viewer` may see, newest first: a unit's own, or the whole building's for the
 * tenant side. Empty for everyone else.
 */
export async function listReports(viewer: ReportViewer): Promise<ReportSummary[]> {
  const rows = await prisma.report.findMany({
    where: reportVisibilityWhere(viewer),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: REPORT_LIST_LIMIT,
    select: SUMMARY,
  });
  const threads = new Map((await listReportThreads(viewer)).map((thread) => [thread.id, thread]));
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt,
    subject: row.subject,
    recipient: row.recipient,
    status: row.status,
    sender: senderOf(row),
    thread: (row.threadId && threads.get(row.threadId)) || null,
  }));
}

/** The threads of the viewer's building, by name, for the tenant side. Nobody else is given one. */
export async function listReportThreads(viewer: ReportViewer): Promise<ReportThreadName[]> {
  if (!keepsTheInbox(viewer) || !viewer.buildingId) return [];
  return prisma.reportThread.findMany({
    where: { buildingId: viewer.buildingId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true },
  });
}

/**
 * One report with its timeline, as `viewer` is shown it, or null if they may not see it
 * (or it does not exist: the two are not told apart). The report's page and its print view
 * both read it here, so the rule is in one place.
 */
export async function readReport(viewer: ReportViewer, id: string): Promise<ReportView | null> {
  // Prisma drops an undefined filter, which would turn this into "any report I may see".
  if (typeof id !== "string" || !id) return null;

  const report = await prisma.report.findFirst({
    where: { AND: [{ id }, reportVisibilityWhere(viewer)] },
    select: {
      ...SUMMARY,
      message: true,
      copyToSender: true,
      copyToTenantRep: true,
      openTokenHash: true,
      statusChanges: { select: { createdAt: true, from: true, to: true, markedBy: true } },
      // Neither a token nor its hash leaves this function: only where a followed link led.
      events: {
        orderBy: { createdAt: "asc" },
        select: { createdAt: true, kind: true, region: true, agentClass: true, link: { select: { url: true } } },
      },
    },
  });
  if (!report) return null;

  const thread = report.threadId ? (await listReportThreads(viewer)).find((candidate) => candidate.id === report.threadId) : undefined;

  const timeline: TimelineEntry[] = [
    { kind: "sent", at: report.createdAt },
    ...report.statusChanges.map((change) => ({ kind: "status" as const, at: change.createdAt, from: change.from, to: change.to, by: change.markedBy })),
    ...report.events.map((event): TimelineEntry => {
      const asked = { at: event.createdAt, region: event.region, agent: event.agentClass };
      return event.kind === "click" && event.link ? { kind: "click", ...asked, url: event.link.url } : { kind: "open", ...asked };
    }),
  ];
  timeline.sort((a, b) => a.at.getTime() - b.at.getTime());

  const byPeople = report.events.filter((event) => event.agentClass !== AUTOMATED);
  const opened = byPeople.filter((event) => event.kind === "open");

  return {
    id: report.id,
    createdAt: report.createdAt,
    subject: report.subject,
    recipient: report.recipient,
    status: report.status,
    sender: senderOf(report),
    thread: thread ?? null,
    message: report.message,
    copies: { sender: report.copyToSender, tenantRep: report.copyToTenantRep },
    tracked: report.openTokenHash !== null,
    timeline,
    opens: {
      count: opened.length,
      first: opened.at(0)?.createdAt ?? null,
      last: opened.at(-1)?.createdAt ?? null,
      clicks: byPeople.length - opened.length,
    },
  };
}

// ─── Marking ─────────────────────────────────────────────

/** What the sender or the tenant rep marks by hand. "opened" is set by the tracking alone. */
export const HAND_STATUSES = ["replied", "resolved", "unresolved"] as const;

/** A status that can be asked for: a hand status, or "sent" to take a mark back. */
export type MarkableStatus = (typeof HAND_STATUSES)[number] | "sent";

export function isMarkableStatus(value: unknown): value is MarkableStatus {
  return value === "sent" || (HAND_STATUSES as readonly unknown[]).includes(value);
}

/** How the admin log names a report's sender: the unit's label or a role. Never a person. */
function senderValue(report: { unit: { label: string } | null; senderRole: string | null }): AuditValue {
  return report.unit ? { unit: report.unit.label } : roleValue(report.senderRole);
}

// What an entry in the admin log about a report needs of it.
const FOR_THE_LOG = {
  buildingId: true,
  unitId: true,
  senderRole: true,
  unit: { select: { label: true, qrTokenCreatedAt: true } },
} satisfies Prisma.ReportSelect;

/**
 * The unit an entry about report `id` concerns: its sender, for as long as the account that
 * sent it lasts. The rule is asked whether the unit, as it is now, would be shown the
 * report. After a rotated door code it would not: the entry then names no unit, and its
 * restricted details are not for the household that lives there next.
 */
async function unitConcerned(
  tx: Prisma.TransactionClient,
  id: string,
  report: { buildingId: string; unitId: string | null; unit: { qrTokenCreatedAt: Date } | null },
): Promise<string | undefined> {
  if (!report.unitId || !report.unit) return undefined;
  const senderNow = { type: "unit", unitId: report.unitId, buildingId: report.buildingId, since: report.unit.qrTokenCreatedAt } as const;
  const stillTheirs = await tx.report.count({ where: { AND: [{ id }, reportVisibilityWhere(senderNow)] } });
  return stillTheirs > 0 ? report.unitId : undefined;
}

/**
 * Marks a report `viewer` may see, and returns the status it now has, or null if there is
 * no such report for them. Every mark is kept for the report's timeline. An admin's mark is
 * an admin action and goes to the admin log with it, in one transaction; a unit marking its
 * own report does not: the log is of what admins do.
 */
export async function markReport(session: Session, id: string, asked: MarkableStatus): Promise<ReportStatus | null> {
  const work = async (tx: Prisma.TransactionClient, record?: RecordAuditEntry) => {
    const report = await tx.report.findFirst({
      where: { AND: [{ id }, reportVisibilityWhere(session)] },
      select: { status: true, ...FOR_THE_LOG },
    });
    if (!report) return null;

    // "sent" takes a mark back: the report is waiting for an answer again, as "opened" if
    // the tracking has seen the recipient's copy loaded by something other than a machine.
    const seen = asked === "sent" ? await tx.emailEvent.count({ where: { reportId: id, agentClass: { not: AUTOMATED } } }) : 0;
    const to: ReportStatus = seen > 0 ? "opened" : asked;
    if (report.status === to) return to;

    await tx.report.update({ where: { id }, data: { status: to } });
    await tx.reportStatusChange.create({
      data: { reportId: id, from: report.status, to, markedBy: session.type === "unit" ? "unit" : session.role },
    });
    // Restricted: that a unit sent a report is for that unit and the tenant side to know.
    await record?.({
      kind: "report_status_changed",
      buildingId: report.buildingId,
      unitId: await unitConcerned(tx, id, report),
      subjectId: id,
      restricted: true,
      details: { sender: senderValue(report), from: { code: report.status }, to: { code: to } },
    });
    return to;
  };

  return session.type === "admin" ? audited(session, work) : prisma.$transaction((tx) => work(tx));
}

// ─── Threads ─────────────────────────────────────────────

/** Longest name of a thread, in characters. */
export const THREAD_TITLE_LIMIT = 200;

/** Where a report is to go: a new thread with this name, an existing thread, or out of its thread. */
export type ThreadTarget = { title: string } | { threadId: string | null };

/**
 * Puts a report of the admin's building into a thread, or takes it out, and records it.
 * Returns null when the report, or the thread asked for, is not there for this admin. A
 * thread left without a report is removed: it was only ever a name for a group.
 */
export function threadReport(session: AdminSession, id: string, target: ThreadTarget): Promise<{ threadId: string | null } | null> {
  return audited(session, async (tx, record) => {
    const report = await tx.report.findFirst({
      where: { AND: [{ id }, reportVisibilityWhere(session)] },
      select: { threadId: true, ...FOR_THE_LOG },
    });
    if (!report) return null;

    let threadId: string | null;
    if ("title" in target) {
      threadId = (await tx.reportThread.create({ data: { buildingId: report.buildingId, title: target.title }, select: { id: true } })).id;
    } else if (target.threadId === null) {
      threadId = null;
    } else {
      // A thread of the report's own building: an id from the request is never taken on trust.
      const thread = await tx.reportThread.findFirst({ where: { id: target.threadId, buildingId: report.buildingId }, select: { id: true } });
      if (!thread) return null;
      threadId = thread.id;
    }
    if (threadId === report.threadId) return { threadId };

    await tx.report.update({ where: { id }, data: { threadId } });
    if (report.threadId) {
      await tx.reportThread.deleteMany({ where: { id: report.threadId, reports: { none: {} } } });
    }
    // The thread's name is not recorded: it may say what the reports in it are about.
    await record({
      kind: threadId ? "report_threaded" : "report_unthreaded",
      buildingId: report.buildingId,
      unitId: await unitConcerned(tx, id, report),
      subjectId: id,
      restricted: true,
      details: { sender: senderValue(report) },
    });
    return { threadId };
  });
}
