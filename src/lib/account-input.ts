import { EMAIL_PATTERN } from "./constants";

// What an account may be given, checked the same way by every route that writes one.
// Nothing here touches the database or a secret, so a form can import it too.

/** Longest text accepted, in characters. */
export const ACCOUNT_LIMITS = {
  name: 100,
  phone: 30,
  email: 320,
};

export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

export const PASSWORD_MIN_LENGTH = 8;
// bcrypt reads the first 72 bytes. The limit is there to bound the work, not to add strength.
export const PASSWORD_MAX_LENGTH = 128;

/**
 * The one spelling of an address that is stored and looked up: trimmed and in lowercase, so
 * "Maria@Example.com" and "maria@example.com" are the same account. Null if `value` is not
 * exactly one address. Every route that writes or searches an account email goes through here.
 */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > ACCOUNT_LIMITS.email || !EMAIL_PATTERN.test(email)) return null;
  return email;
}

/**
 * The value trimmed, "" if it was left out, or null if it is not text of at most `max`
 * characters that the database can store: Postgres takes no NUL character.
 */
export function boundedText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max || value.includes("\0")) return null;
  return value.trim();
}

/** Why `value` cannot be a new password, or null if it can. */
export function passwordProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (value.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters`;
  }
  return null;
}
