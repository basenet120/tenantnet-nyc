import type { Prisma } from "@/generated/prisma/client";
import { audited } from "./audit-log";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { Refused, meetingWhere, modeWhileWriting, motionWhere, namesRow, readsAsTenantSide, textOf, type AdminSession } from "./governance";
import { GOVERNANCE_LIMITS, type ActiveMode, type Choice, type Majority } from "./governance-limits";
import { accountStart, type PostViewer } from "./post-filters";
import { fromWeight, outcomeOf, toWeight, type Counted, type Outcome } from "./votes";
import { votersIn } from "./weights";

// Opening a motion, voting on it and closing it, and what each viewer is told of a vote.
//
// 1. OPENING freezes everything the result depends on: who may vote (motion_seats: each
//    registered unit, its account and its weight at that moment: ./weights.ts) and the
//    rules. A unit that registers later, a rotated door code, a changed weight or a changed
//    rule moves nothing.
// 2. A SEAT is an account's. The household that registers a unit after its door code was
//    rotated cannot vote in the seat of the one before it, and is not told that it had one.
// 3. ONE VOTE a seat, for good: motion_votes.seat_id is unique in the database. Voting takes
//    the motion's row for sharing and closing takes it for itself, so a vote is either in
//    the count or refused, never lost.
// 4. A ROLL CALL keeps how each unit voted, and shows the building's tenant side who has
//    voted while it is open and how once it is closed.
// 5. ANONYMOUS means that no row says how a unit voted, and that the site shows it to nobody.
//    The vote is a row that says a seat was voted, with no choice, and one of three numbers in
//    motion_tallies goes up in the same transaction. Nothing else is written, and neither
//    row has a time. The numbers are read by closeMotion() and by nothing else: no page,
//    route, log line or audit entry gives them while the motion is open. Who voted is not
//    listed either, only how many. Whoever runs the database can still work a vote out while
//    the motion is open: two copies of it, its own record of changes, or a log of statements
//    with their values, put the seat that was voted next to the number that went up. The
//    page says so (gov_vote_anonymous_note); promise no more than that.
// 6. A unit's vote is not an admin's action and is never in the audit log.

type UnitSession = Extract<NonNullable<SessionData>, { type: "unit" }>;
type Db = Prisma.TransactionClient;

type LockedMotion = { status: "draft" | "open" | "closed"; anonymous: boolean };

/** The motion `id`, if `viewer` is shown it, with its row held until the transaction ends. */
export async function lockMotion(tx: Db, viewer: PostViewer, id: string, lock: "share" | "update"): Promise<LockedMotion | null> {
  if (!namesRow(id) || (await tx.motion.count({ where: { AND: [{ id }, motionWhere(viewer)] } })) === 0) return null;
  // The status is read under the lock: what was read before it may have changed since.
  const [row] =
    lock === "share"
      ? await tx.$queryRaw<LockedMotion[]>`SELECT "status"::text AS "status", "anonymous" FROM "motions" WHERE "id" = ${id} FOR SHARE`
      : await tx.$queryRaw<LockedMotion[]>`SELECT "status"::text AS "status", "anonymous" FROM "motions" WHERE "id" = ${id} FOR UPDATE`;
  return row ?? null;
}

/** What a request that writes the draft of a motion may store. */
export function motionInput(body: Record<string, unknown>) {
  const { anonymous, meetingId } = body;
  if (typeof anonymous !== "boolean") throw new Refused("Say whether the vote is anonymous");
  if (meetingId !== undefined && meetingId !== null && !namesRow(meetingId)) throw new Refused("The meeting must be one of the building's");
  return {
    title: textOf(body.title, "A title", GOVERNANCE_LIMITS.motionTitle, { required: true }),
    body: textOf(body.body, "The text", GOVERNANCE_LIMITS.motionText),
    anonymous,
    meetingId: meetingId ?? null,
  };
}

/**
 * Whether a motion may belong to the meeting `meetingId`: none, or one the writer is shown.
 * Never a closed session, which is answered as a meeting that does not exist: the units
 * vote on a motion, and are not told of that session.
 */
export const mayAttach = async (db: Db, viewer: PostViewer, meetingId: string | null): Promise<boolean> =>
  meetingId === null || (await db.meeting.count({ where: { AND: [{ id: meetingId, closed: false }, meetingWhere(viewer)] } })) > 0;

export type Opened = { opened: true } | { refused: "not_found" | "not_a_draft" | "nobody" | "unequal" };

/** Opens a draft for voting: freezes who may vote and the rules. */
export async function openMotion(session: AdminSession, buildingId: string, id: string): Promise<Opened> {
  return audited(session, async (tx, record): Promise<Opened> => {
    const rules = await modeWhileWriting(tx, buildingId);
    const motion = rules && (await lockMotion(tx, session, id, "update"));
    if (!rules || !motion) return { refused: "not_found" };
    if (motion.status !== "draft") return { refused: "not_a_draft" };

    const { voters, voting } = await votersIn(tx, buildingId, rules.mode);
    if (voters.length === 0) return { refused: "nobody" };
    // The total of unequal weights is arithmetic away from who voted how: 251 shares for a
    // motion are the units whose shares add up to 251. So an anonymous vote counts units, and
    // only where every unit weighs the same.
    if (motion.anonymous && voters.some((voter) => voter.weight !== voters[0].weight)) return { refused: "unequal" };

    await tx.motionSeat.createMany({ data: voters.map(({ weight, ...voter }) => ({ ...voter, motionId: id, weight: fromWeight(weight) })) });
    if (motion.anonymous) await tx.motionTally.create({ data: { motionId: id } });
    await tx.motion.update({
      where: { id },
      data: {
        status: "open",
        mode: rules.mode,
        openedAt: new Date(),
        openedByRole: session.role,
        quorumPercent: rules.quorumPercent,
        majorityRule: rules.majorityRule,
        eligibleUnits: voters.length,
        eligibleWeight: fromWeight(voting),
      },
    });
    await record({ kind: "motion_opened", buildingId, subjectId: id, details: { type: { code: motion.anonymous ? "vote_anonymous" : "vote_roll_call" }, units: String(voters.length) } });
    return { opened: true };
  });
}

export type Voted = "voted" | "not_found" | "not_open" | "not_listed" | "already_voted";

/** Casts the vote of the caller's unit. It cannot be changed or taken back. */
export async function castVote(session: UnitSession, id: string, choice: Choice): Promise<Voted> {
  try {
    return await prisma.$transaction(async (tx): Promise<Voted> => {
      const motion = await lockMotion(tx, session, id, "share");
      if (!motion) return "not_found";
      if (motion.status !== "open") return "not_open";

      // The seat of this very account, and only while the account lasts.
      const since = accountStart(session);
      const seat =
        since && (await tx.unit.count({ where: { id: session.unitId, qrTokenCreatedAt: since } })) > 0
          ? await tx.motionSeat.findFirst({ where: { motionId: id, unitId: session.unitId, accountSince: since }, select: { id: true } })
          : null;
      if (!seat) return "not_listed";

      await tx.motionVote.create({ data: { seatId: seat.id, choice: motion.anonymous ? null : choice }, select: { id: true } });
      // The statement names all three numbers, so that its text is the same for every vote. Its values are not.
      const raised = (counted: Choice) => ({ increment: choice === counted ? 1 : 0 });
      if (motion.anonymous) await tx.motionTally.update({ where: { motionId: id }, data: { yes: raised("yes"), no: raised("no"), abstain: raised("abstain") }, select: { id: true } });
      return "voted";
    });
  } catch (error) {
    // The seat was voted already, a moment ago or long since: the database refused a second row.
    if ((error as { code?: string }).code === "P2002") return "already_voted";
    // The original error can quote the statement that failed, and with it the choice. It
    // would end up in the server's log, so it goes no further than this.
    throw new Error("[votes] A vote could not be recorded.");
  }
}

export type Closed = { closed: true; outcome: Outcome } | { refused: "not_found" | "not_open" };

/** Closes a motion: counts the votes, works out what they decided and keeps both. Final. */
export async function closeMotion(session: AdminSession, buildingId: string, id: string): Promise<Closed> {
  return audited(session, async (tx, record): Promise<Closed> => {
    const motion = await lockMotion(tx, session, id, "update");
    if (!motion) return { refused: "not_found" };
    if (motion.status !== "open") return { refused: "not_open" };

    const rules = await tx.motion.findUniqueOrThrow({ where: { id }, select: { quorumPercent: true, majorityRule: true, eligibleWeight: true, tally: true } });
    const seats = await tx.motionSeat.findMany({ where: { motionId: id }, select: { weight: true, vote: { select: { choice: true } } } });
    const voted = seats.flatMap((seat) => (seat.vote ? [{ choice: seat.vote.choice, weight: toWeight(seat.weight) }] : []));

    const units = { yes: 0, no: 0, abstain: 0 };
    const counted: Counted = { yes: BigInt(0), no: BigInt(0), abstain: BigInt(0) };
    if (motion.anonymous) {
      // Every seat of an anonymous motion weighs the same: openMotion() sees to it.
      const weight = seats[0] ? toWeight(seats[0].weight) : BigInt(0);
      for (const choice of ["yes", "no", "abstain"] as const) {
        units[choice] = rules.tally?.[choice] ?? 0;
        counted[choice] = BigInt(units[choice]) * weight;
      }
    } else {
      for (const { choice, weight } of voted) {
        if (!choice) continue;
        units[choice] += 1;
        counted[choice] += weight;
      }
    }
    if (units.yes + units.no + units.abstain !== voted.length || !rules.eligibleWeight || !rules.quorumPercent || !rules.majorityRule) {
      throw new Error("[votes] The count does not match the number of units that voted. The motion stays open.");
    }

    const outcome = outcomeOf(counted, toWeight(rules.eligibleWeight), { quorumPercent: rules.quorumPercent, majorityRule: rules.majorityRule });
    await tx.motion.update({
      where: { id },
      data: {
        status: "closed",
        closedAt: new Date(),
        closedByRole: session.role,
        outcome,
        yesUnits: units.yes,
        noUnits: units.no,
        abstainUnits: units.abstain,
        yesWeight: fromWeight(counted.yes),
        noWeight: fromWeight(counted.no),
        abstainWeight: fromWeight(counted.abstain),
      },
    });
    await tx.motionTally.deleteMany({ where: { motionId: id } });
    await record({ kind: "motion_closed", buildingId, subjectId: id, details: { outcome: { code: `outcome_${outcome}` } } });
    return { closed: true, outcome };
  });
}

// ─── Reading ─────────────────────────────────────────────

/** A motion in a list. */
export type MotionLine = { id: string; title: string; status: "draft" | "open" | "closed"; anonymous: boolean; outcome: Outcome | null };

const LINE = { id: true, title: true, status: true, anonymous: true, outcome: true } satisfies Prisma.MotionSelect;

/** The motions `viewer` is shown, or those of one meeting: the open ones first, then the newest. */
export async function listMotions(viewer: PostViewer, meetingId?: string): Promise<MotionLine[]> {
  const rows = await prisma.motion.findMany({
    where: { AND: [motionWhere(viewer), meetingId === undefined ? {} : { meetingId }] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: LINE,
  });
  const order = { open: 0, draft: 1, closed: 2 };
  return rows.sort((a, b) => order[a.status] - order[b.status]);
}

/**
 * A count: how many units, and what they weigh together. The weight is null for the
 * management side: a managing agent knows each unit's shares, and could work out from a
 * total of them which units make it up.
 */
export type Count = { units: number; weight: string | null };

export type ShownMotion = MotionLine & {
  mode: ActiveMode;
  body: string;
  meeting: { id: string; title: string } | null;
  /** Null for a draft, and for the management side. */
  vote: {
    openedAt: Date;
    quorumPercent: number;
    majorityRule: Majority;
    /** Who may vote, all together. */
    eligible: { units: number; weight: string };
    /** How many have voted. */
    voted: number;
    /** A roll call: the units that voted, and how once it is closed. Null for an anonymous vote. */
    roll: { unit: string; weight: string; choice: Choice | null }[] | null;
  } | null;
  /** Null until it is closed. */
  result: ({ closedAt: Date; outcome: Outcome } & Record<Choice, Count>) | null;
  /** The viewer's own unit: not on the list, or whether it voted and, in a roll call, how. Null for an admin. */
  own: { listed: false } | { listed: true; voted: boolean; choice: Choice | null; weight: string } | null;
};

/** One motion as `viewer` is shown it, or null. Every page that shows a motion reads it here. */
export async function readMotion(viewer: PostViewer, id: string): Promise<ShownMotion | null> {
  if (!namesRow(id)) return null;
  // The tally is not selected, here or anywhere but in closeMotion().
  const motion = await prisma.motion.findFirst({
    where: { AND: [{ id }, motionWhere(viewer)] },
    select: {
      ...LINE,
      mode: true,
      body: true,
      meetingId: true,
      openedAt: true,
      quorumPercent: true,
      majorityRule: true,
      eligibleUnits: true,
      eligibleWeight: true,
      closedAt: true,
      yesUnits: true,
      noUnits: true,
      abstainUnits: true,
      yesWeight: true,
      noWeight: true,
      abstainWeight: true,
    },
  });
  if (!motion || motion.mode === "none") return null;

  const meeting = motion.meetingId
    ? await prisma.meeting.findFirst({ where: { AND: [{ id: motion.meetingId }, meetingWhere(viewer)] }, select: { id: true, title: true } })
    : null;

  let vote: ShownMotion["vote"] = null;
  let own: ShownMotion["own"] = null;
  // The management side is told the result, as totals, and nothing else of a vote: not even
  // how many could vote, which is how many units have registered.
  const tenantSide = readsAsTenantSide(viewer);
  if (tenantSide && motion.status !== "draft" && motion.openedAt && motion.quorumPercent && motion.majorityRule && motion.eligibleUnits !== null && motion.eligibleWeight) {
    const cast = { seat: { motionId: id } };
    const votes = motion.anonymous ? null : await prisma.motionVote.findMany({ where: cast, select: { choice: motion.status === "closed", seat: { select: { unitLabel: true, weight: true } } } });
    vote = {
      openedAt: motion.openedAt,
      quorumPercent: motion.quorumPercent,
      majorityRule: motion.majorityRule,
      eligible: { units: motion.eligibleUnits, weight: motion.eligibleWeight.toString() },
      voted: votes ? votes.length : await prisma.motionVote.count({ where: cast }),
      roll:
        votes &&
        votes
          .map((one) => ({ unit: one.seat.unitLabel, weight: one.seat.weight.toString(), choice: one.choice ?? null }))
          .sort((a, b) => a.unit.localeCompare(b.unit, "en", { numeric: true })),
    };
    const since = viewer.type === "unit" ? accountStart(viewer) : null;
    if (viewer.type === "unit") {
      const seat = since && (await prisma.motionSeat.findFirst({ where: { motionId: id, unitId: viewer.unitId, accountSince: since }, select: { weight: true, vote: { select: { choice: true } } } }));
      own = seat ? { listed: true, voted: seat.vote !== null, choice: seat.vote?.choice ?? null, weight: seat.weight.toString() } : { listed: false };
    }
  }

  const count = (units: number | null, weight: { toString(): string } | null): Count => ({ units: units ?? 0, weight: tenantSide ? (weight?.toString() ?? "0") : null });
  return {
    id: motion.id,
    title: motion.title,
    status: motion.status,
    anonymous: motion.anonymous,
    outcome: motion.outcome,
    mode: motion.mode,
    body: motion.body,
    meeting,
    vote,
    result:
      motion.closedAt && motion.outcome
        ? {
            closedAt: motion.closedAt,
            outcome: motion.outcome,
            yes: count(motion.yesUnits, motion.yesWeight),
            no: count(motion.noUnits, motion.noWeight),
            abstain: count(motion.abstainUnits, motion.abstainWeight),
          }
        : null,
    own,
  };
}
