// What associations and boards accept: the closed lists, and the longest texts. No database
// here: the forms in the browser read these too. Who sees and does what is in
// ./governance.ts, and the arithmetic of a vote in ./votes.ts.

/** How a building can govern itself, besides "none". */
export const GOVERNANCE_MODES = ["association", "coop", "condo"] as const;
export type ActiveMode = (typeof GOVERNANCE_MODES)[number];

/** The offices an election fills, each worded by "gov_office_<code>". */
export const OFFICES = ["president", "vice_president", "secretary", "treasurer"] as const;
export type OfficeCode = (typeof OFFICES)[number];

/** What a unit can answer to a motion, each worded by "gov_choice_<code>". */
export const VOTE_CHOICES = ["yes", "no", "abstain"] as const;
export type Choice = (typeof VOTE_CHOICES)[number];

/** What share of the votes cast a motion needs, each worded by "gov_majority_<code>". */
export const MAJORITY_RULES = ["more_than_half", "two_thirds", "three_quarters"] as const;
export type Majority = (typeof MAJORITY_RULES)[number];

/** The quorum a building can set, in whole percent. The database refuses anything else. */
export const QUORUM_PERCENT = { min: 10, max: 100 };

export const isOneOf = <Code extends string>(codes: readonly Code[], value: unknown): value is Code => (codes as readonly unknown[]).includes(value);

/** Longest text accepted, in characters, and how much a building may keep. */
export const GOVERNANCE_LIMITS = {
  meetingTitle: 200,
  meetingPlace: 200,
  agenda: 10_000,
  minutes: 30_000,
  motionTitle: 200,
  motionText: 10_000,
  committeeName: 60,
  committeesPerBuilding: 30,
};
