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

/** Whether `viewer` keeps the meetings it is shown: calls and changes them, writes and publishes their minutes. */
export const keepsMeetings = (viewer: PostViewer): boolean => can(viewer, "association");

/** The meeting `id` if `viewer` is shown it, with its row held until the transaction ends, and whether minutes of it are published. */
export async function lockMeeting(tx: Prisma.TransactionClient, viewer: PostViewer, id: string) {
  if (!namesRow(id)) return null;
  await tx.$queryRaw`SELECT 1 FROM "meetings" WHERE "id" = ${id} FOR UPDATE`;
  const meeting = await tx.meeting.findFirst({
    where: { AND: [{ id }, meetingWhere(viewer)] },
    select: { id: true, title: true, startsAt: true, place: true, agenda: true, _count: { select: { minutes: true, motions: true } } },
  });
  return meeting && { ...meeting, published: meeting._count.minutes > 0, hasMotions: meeting._count.motions > 0 };
}

export type MeetingLine = { id: string; title: string; startsAt: Date; place: string; published: boolean };

/** The newest meetings `viewer` is shown, the latest first. */
export async function listMeetings(viewer: PostViewer): Promise<MeetingLine[]> {
  const meetings = await prisma.meeting.findMany({
    where: meetingWhere(viewer),
    orderBy: [{ startsAt: "desc" }, { id: "desc" }],
    take: 100,
    select: { id: true, title: true, startsAt: true, place: true, _count: { select: { minutes: true } } },
  });
  return meetings.map(({ _count, ...meeting }) => ({ ...meeting, published: _count.minutes > 0 }));
}

export type ShownMeeting = {
  id: string;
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
  const keeps = keepsMeetings(viewer);
  const meeting = await prisma.meeting.findFirst({
    where: { AND: [{ id }, meetingWhere(viewer)] },
    select: {
      id: true,
      mode: true,
      title: true,
      startsAt: true,
      place: true,
      agenda: true,
      minutesDraft: keeps,
      minutes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, body: true, publishedByRole: true, createdAt: true } },
    },
  });
  if (!meeting || meeting.mode === "none") return null;
  const { minutesDraft, mode, ...shown } = meeting;
  return { ...shown, mode, draft: keeps ? (minutesDraft ?? "") : null };
}
