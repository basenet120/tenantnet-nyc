import bcrypt from "bcryptjs";

const BCRYPT_COST = 12;

/**
 * A bcrypt hash, at the cost above, of random bytes that were thrown away: no password
 * anyone has matches it. See passwordMatches.
 */
export const DECOY_PASSWORD_HASH = "$2b$12$p0ZYItb.86AGxshY6A8/neRQZRYNR7EraxWewwoF1PaqLqcGnil.q";

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/**
 * Whether `password` is the one behind `hash`. Without a hash (no such account, or one that
 * has no password yet) the attempt is still compared, against the decoy, and is refused: a
 * wrong guess then takes as long for an account that does not exist as for one that does.
 */
export async function passwordMatches(password: string, hash: string | null | undefined): Promise<boolean> {
  const matches = await bcrypt.compare(password, hash || DECOY_PASSWORD_HASH);
  return matches && Boolean(hash);
}
