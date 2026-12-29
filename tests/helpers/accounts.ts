import bcrypt from "bcryptjs";
import { beforeEach, vi } from "vitest";
import { DECOY_PASSWORD_HASH } from "@/lib/passwords";

const hash = bcrypt.hash.bind(bcrypt) as (password: string, cost: number) => Promise<string>;
const compare = bcrypt.compare.bind(bcrypt) as (password: string, stored: string) => Promise<boolean>;

// Stands in for the app's decoy hash, at the cheapest cost.
const CHEAP_DECOY = bcrypt.hashSync("the-password-of-no-account", 4);

/** A hash of `password` to store on a unit or an admin that a test creates. */
export const passwordHashFor = (password: string) => hash(password, 4);

/**
 * bcryptjs is pure JavaScript: at the app's cost one password takes about a quarter of a
 * second. Call this at the top of a test file whose routes hash or check passwords. They
 * then work at the cheapest cost; which passwords are hashed and compared, and how often,
 * stays exactly the same. tests/passwords.test.ts checks the real cost.
 */
export function cheapPasswordHashing() {
  beforeEach(() => {
    vi.spyOn(bcrypt, "hash").mockImplementation(((password: string) => hash(password, 4)) as typeof bcrypt.hash);
    vi.spyOn(bcrypt, "compare").mockImplementation(((password: string, stored: string) =>
      compare(password, stored === DECOY_PASSWORD_HASH ? CHEAP_DECOY : stored)) as typeof bcrypt.compare);
  });
}

/** How many passwords were checked since the test began. Needs cheapPasswordHashing(). */
export const passwordChecks = () => vi.mocked(bcrypt.compare).mock.calls.length;
