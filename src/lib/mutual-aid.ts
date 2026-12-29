import { NextResponse } from "next/server";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { MUTUAL_AID_LIMITS, PHONE_PATTERN, SKILLS, isSkill, type Skill } from "./mutual-aid-limits";
import { can } from "./permissions";

// Mutual aid, besides the sections of that kind: the skills directory (what a household
// says it can help its neighbours with) and a building's list of local resources.
//
// 1. Both are for the tenant side of one building: its units, its tenant rep, and a system
//    admin who has entered it. A management rep represents the landlord and is shown
//    neither, and no count or page tells it whether either is in use. Who reads is
//    mutualAidReader(), and every page and route asks it.
// 2. An entry in the directory is a household's, not an apartment's. It is stored with the
//    unit's qr_token_created_at (ownerSince); a rotated door code changes that column, and
//    the entry is shown to nobody from then on: currentSkillListings().
// 3. Only a unit adds, changes or removes its own entry. The tenant side's admins can
//    remove one, and keep the list of resources; each of those is recorded in the audit log.

type Session = NonNullable<SessionData>;

/**
 * How `session` stands to the directory and the list of the building it is in: a "unit"
 * reads both and keeps its own entry in the directory; a "keeper" (an admin whose role
 * holds "mutual_aid": the tenant rep, or a system admin) reads both, removes entries from
 * the directory and keeps the list; null reads nothing. No role on the management side can
 * hold that permission, and an admin on the tenant side without it gets null as well.
 */
export function mutualAidReader(session: Session): "unit" | "keeper" | null {
  if (session.type === "unit") return "unit";
  return can(session, "mutual_aid") ? "keeper" : null;
}

/** One entry of the directory as it is shown: a unit's label and what the unit wrote. */
export type ShownSkillListing = { id: string; unitId: string; unitLabel: string; skills: Skill[]; note: string };

/**
 * THE rule for which entries of the directory exist for anyone: those of `buildingId`
 * whose household still holds the unit. Every page and route that shows an entry, or acts
 * on one by its id, reads it through this. Pass `id` for one entry: an entry of another
 * building, and one a household before left behind, are not found.
 *
 * Nothing of a unit is read but its label and when its door code was issued: no name, no
 * address, no phone number.
 */
export async function currentSkillListings(buildingId: string, id?: string): Promise<ShownSkillListing[]> {
  // Postgres cannot look up a NUL character.
  if (id !== undefined && (!id || id.includes("\0"))) return [];
  const rows = await prisma.skillListing.findMany({
    where: { buildingId, ...(id !== undefined && { id }) },
    select: {
      id: true,
      unitId: true,
      ownerSince: true,
      skills: true,
      note: true,
      unit: { select: { label: true, floor: true, letter: true, qrTokenCreatedAt: true } },
    },
  });
  return rows
    .filter((row) => row.ownerSince.getTime() === row.unit.qrTokenCreatedAt.getTime())
    .sort((a, b) => a.unit.floor - b.unit.floor || a.unit.letter.localeCompare(b.unit.letter))
    .map((row) => ({ id: row.id, unitId: row.unitId, unitLabel: row.unit.label, skills: row.skills.filter(isSkill), note: row.note }));
}

// ─── What a request may store ────────────────────────────

const refuse = (error: string) => ({ refusal: NextResponse.json({ error }, { status: 400 }) });

// A list passes too, and has none of the fields: each is then refused as missing.
const isRecord = (body: unknown): body is Record<string, unknown> => body !== null && typeof body === "object";

/**
 * The body of a request that saves a unit's entry in the directory: skills from the list,
 * each once, and a short note. Which unit it is for is never read from the body.
 */
export function readSkillInput(body: unknown): { skills: Skill[]; note: string } | { refusal: NextResponse } {
  if (!isRecord(body)) return refuse("Invalid request");
  const { skills, note = "" } = body;

  if (!Array.isArray(skills) || skills.length === 0 || skills.length > SKILLS.length || !skills.every(isSkill)) {
    return refuse("Choose at least one skill from the list");
  }
  // Postgres cannot store a NUL character in text.
  if (typeof note !== "string" || note.includes("\0")) {
    return refuse("The note must be text");
  }
  const text = note.trim();
  if (text.length > MUTUAL_AID_LIMITS.skillNote) {
    return refuse(`The note is too long. Maximum ${MUTUAL_AID_LIMITS.skillNote} characters`);
  }
  // In the order of the list, each once.
  return { skills: SKILLS.filter((skill) => skills.includes(skill)), note: text };
}

export type ResourceInput = { name: string; description: string; phone: string | null; address: string | null; url: string | null };

/** A field of an entry that may be left out: trimmed text within `limit`, or null when empty. */
function optionalText(value: unknown, limit: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const text = value.trim();
  return text.length > limit ? undefined : text || null;
}

/**
 * The body of a request that adds or changes an entry in the list of local resources: the
 * whole entry, as the form sends it. A field that is left out is empty. Every field is
 * plain text and is shown as text; the web address is one only if it is http or https, and
 * is stored as the server wrote it out, never as it was typed.
 */
export function readResourceInput(body: unknown): ResourceInput | { refusal: NextResponse } {
  if (!isRecord(body)) return refuse("Invalid request");

  const name = optionalText(body.name, MUTUAL_AID_LIMITS.resourceName);
  if (!name) return refuse(`An entry needs a name of at most ${MUTUAL_AID_LIMITS.resourceName} characters`);

  const description = optionalText(body.description, MUTUAL_AID_LIMITS.resourceDescription);
  if (description === undefined) return refuse(`What it is: text of at most ${MUTUAL_AID_LIMITS.resourceDescription} characters`);

  const phone = optionalText(body.phone, MUTUAL_AID_LIMITS.resourcePhone);
  if (phone === undefined || (phone && !PHONE_PATTERN.test(phone))) {
    return refuse(`The phone number must be a number of at most ${MUTUAL_AID_LIMITS.resourcePhone} characters`);
  }

  const address = optionalText(body.address, MUTUAL_AID_LIMITS.resourceAddress);
  if (address === undefined) return refuse(`The address must be text of at most ${MUTUAL_AID_LIMITS.resourceAddress} characters`);

  const typedUrl = optionalText(body.url, MUTUAL_AID_LIMITS.resourceUrl);
  const url = typedUrl ? webAddress(typedUrl) : typedUrl;
  if (url === undefined || (url && url.length > MUTUAL_AID_LIMITS.resourceUrl)) {
    return refuse("The website must be an address that starts with http:// or https://");
  }

  return { name, description: description ?? "", phone, address, url };
}

/**
 * `typed` as a web address, or undefined if it is not one: http or https only, so that a
 * link in the list can never run a script ("javascript:") or open anything but a page, and
 * without a user name or password in it.
 */
function webAddress(typed: string): string | undefined {
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password) return undefined;
  return url.href;
}

/** What the routes that change the directory or the list allow one account in an hour. */
export const SKILL_RATE_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 };
export const KEEPER_RATE_LIMIT = { limit: 60, windowMs: 60 * 60 * 1000 };
