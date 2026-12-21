import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { meetingWhere, namesRow, Refused, textOf } from "./governance";
import { GOVERNANCE_LIMITS, type ActiveMode } from "./governance-limits";
import { newYorkMoment } from "./new-york-time";
import { can } from "./permissions";
import type { PostViewer } from "./post-filters";

// Meetings and their minutes.
//
// 1. A meeting is shown to the building from the moment it is called: calling it is the
//    announcement. It is changed freely until its minutes are published, and then it is a
//    record that nothing changes (trigger "meetings_keep_what_was_published").
// 2. Minutes are written as a draft that only their keepers see, and published. Published
//    minutes are never edited: a correction is published after them and shown under them,
//    with its date and the role that published it. The first text stays readable.
// 3. A closed session is a board's: called, read and written by whoever holds "board", and
//    closed for good. The holders of "association" keep the open ones. What is recorded
//    about a closed session has kinds of its own, which readAuditLog() gives nobody else.

/** What a request that calls or changes a meeting may store. */
export const meetingInput = (body: Record<string, unknown>) => {
  const startsAt = newYorkMoment(body.startsAt);
  if (!startsAt) throw new Refused("When the meeting starts must be a date and a time in New York");
  return {
    title: textOf(body.title, "A title", GOVERNANCE_LIMITS.meetingTitle, { required: true }),
    startsAt,
    place: textOf(body.place, "The place", GOVERNANCE_LIMITS.meetingPlace),
    agenda: textOf(body.agenda, "The agenda", GOVERNANCE_LIMITS.agenda),
  };
};

/** Whether `viewer` keeps the open meetings (or the closed sessions) it is shown: calls and changes them, writes and publishes their minutes. */
export const keepsMeetings = (viewer: PostViewer, closed = false): boolean => can(viewer, closed ? "board" : "association");

/** The kinds a meeting's actions are recorded under. */
export const kindsFor = (closed: boolean) =>
  closed
    ? ({ called: "closed_session_called", changed: "closed_session_changed", removed: "closed_session_removed", published: "closed_session_minutes_published", corrected: "closed_session_minutes_corrected" } as const)
    : ({ called: "meeting_called", changed: "meeting_changed", removed: "meeting_removed", published: "minutes_published", corrected: "minutes_corrected" } as const);

/** The meeting `id` if `viewer` is shown it, with its row held until the transaction ends: whether the viewer keeps it, whether its minutes are published, and the kinds its actions are recorded under. */
export async function lockMeeting(tx: Prisma.TransactionClient, viewer: PostViewer, id: string) {
  if (!namesRow(id)) return null;
  await tx.$queryRaw`SELECT 1 FROM "meetings" WHERE "id" = ${id} FOR UPDATE`;
  const meeting = await tx.meeting.findFirst({
    where: { AND: [{ id }, meetingWhere(viewer)] },
    select: { id: true, closed: true, title: true, startsAt: true, place: true, agenda: true, _count: { select: { minutes: true, motions: true } } },
  });
  return meeting && { ...meeting, keeps: keepsMeetings(viewer, meeting.closed), kinds: kindsFor(meeting.closed), published: meeting._count.minutes > 0, hasMotions: meeting._count.motions > 0 };
}

export type MeetingLine = { id: string; closed: boolean; title: string; startsAt: Date; place: string; published: boolean };

/** The newest meetings `viewer` is shown, the latest first. */
export async function listMeetings(viewer: PostViewer): Promise<MeetingLine[]> {
  const meetings = await prisma.meeting.findMany({
    where: meetingWhere(viewer),
    orderBy: [{ startsAt: "desc" }, { id: "desc" }],
    take: 100,
    select: { id: true, closed: true, title: true, startsAt: true, place: true, _count: { select: { minutes: true } } },
  });
  return meetings.map(({ _count, ...meeting }) => ({ ...meeting, published: _count.minutes > 0 }));
}

export type ShownMeeting = {
  id: string;
  closed: boolean;
  mode: ActiveMode;
  title: string;
  startsAt: Date;
  place: string;
  agenda: string;
  /** The published minutes, and every correction to them, in the order they were published. */
  minutes: { id: string; body: string; publishedByRole: string; createdAt: Date }[];
  /** What is being written, for whoever keeps the meeting. Null for everyone else. */
  draft: string | null;
};

/** One meeting as `viewer` is shown it, or null. */
export async function readMeeting(viewer: PostViewer, id: string): Promise<ShownMeeting | null> {
  if (!namesRow(id)) return null;
  const meeting = await prisma.meeting.findFirst({
    where: { AND: [{ id }, meetingWhere(viewer)] },
    select: {
      id: true,
      mode: true,
      closed: true,
      title: true,
      startsAt: true,
      place: true,
      agenda: true,
      minutes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, body: true, publishedByRole: true, createdAt: true } },
    },
  });
  if (!meeting || meeting.mode === "none") return null;
  // A draft is read only for whoever writes it.
  const written = keepsMeetings(viewer, meeting.closed) ? await prisma.meeting.findUnique({ where: { id }, select: { minutesDraft: true } }) : null;
  return { ...meeting, mode: meeting.mode, draft: written?.minutesDraft ?? null };
}
