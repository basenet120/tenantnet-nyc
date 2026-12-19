import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import { DECOY_PASSWORD_HASH, hashPassword, passwordMatches } from "@/lib/passwords";

// This file works at the app's real cost, which the other tests replace with a cheap one
// (see cheapPasswordHashing). Each hash or check here takes about a quarter of a second.
describe("hashPassword", () => {
  it("makes a bcrypt hash at cost 12 that only its own password matches", async () => {
    const hash = await hashPassword("a-test-password");

    expect(hash).not.toContain("a-test-password");
    expect(bcrypt.getRounds(hash)).toBe(12);
    expect(await passwordMatches("a-test-password", hash)).toBe(true);
    expect(await passwordMatches("another-password", hash)).toBe(false);
  });
});

describe("passwordMatches", () => {
  it.each([
    ["no hash", null],
    ["a missing hash", undefined],
    ["an empty hash", ""],
  ])("refuses every password when there is %s, after checking it against the decoy", async (_case, hash) => {
    const compare = vi.spyOn(bcrypt, "compare");

    expect(await passwordMatches("a-test-password", hash)).toBe(false);

    expect(compare).toHaveBeenCalledExactlyOnceWith("a-test-password", DECOY_PASSWORD_HASH);
  });

  // The decoy has to cost what a real hash costs, or the time a refusal takes gives it away.
  it("uses a decoy that is a real hash at the same cost", () => {
    expect(DECOY_PASSWORD_HASH).toHaveLength(60);
    expect(bcrypt.getRounds(DECOY_PASSWORD_HASH)).toBe(12);
  });
});
