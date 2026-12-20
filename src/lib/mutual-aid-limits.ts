// What the skills directory and the list of local resources accept. No database here: the
// forms in the browser read these too. The rules for who sees what are in ./mutual-aid.ts.

/**
 * What a household can say it helps with, in the order the form offers them. A code is
 * worded by the string "skill_<code>" among the app's strings. Removing a code hides it
 * from the entries that have it; it does not delete them.
 */
export const SKILLS = [
  "electrical",
  "plumbing",
  "repairs",
  "medical",
  "legal",
  "translation",
  "paperwork",
  "tech",
  "childcare",
  "elder_care",
  "tutoring",
  "errands",
  "pet_care",
  "other",
] as const;

export type Skill = (typeof SKILLS)[number];

export const isSkill = (value: unknown): value is Skill => SKILLS.includes(value as Skill);

/** Longest text accepted, in characters, and how many entries a building's list may hold. */
export const MUTUAL_AID_LIMITS = {
  skillNote: 300,
  resourceName: 100,
  resourceDescription: 300,
  resourcePhone: 30,
  resourceAddress: 200,
  resourceUrl: 500,
  resourcesPerBuilding: 100,
};

/** A telephone number as it is written down: digits and the marks between them. */
export const PHONE_PATTERN = /^[0-9+()\-. x#*]*[0-9][0-9+()\-. x#*]*$/;
