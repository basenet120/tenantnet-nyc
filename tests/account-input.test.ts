import { describe, expect, it } from "vitest";
import { boundedText, normalizeEmail, passwordProblem } from "@/lib/account-input";

describe("normalizeEmail", () => {
  it.each([
    ["maria@example.test", "maria@example.test"],
    ["Maria.Lopez@Example.TEST", "maria.lopez@example.test"],
    ["  maria@example.test \n", "maria@example.test"],
    ["maria+building@example.test", "maria+building@example.test"],
    ["JÖRG@example.test", "jörg@example.test"],
  ])("stores %j as %j", (typed, stored) => {
    expect(normalizeEmail(typed)).toBe(stored);
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["an empty string", ""],
    ["only spaces", "   "],
    ["a number", 5],
    ["a list", ["maria@example.test"]],
    ["no @", "maria.example.test"],
    ["no dot after the @", "maria@localhost"],
    ["a display name", "Maria <maria@example.test>"],
    ["two addresses", "maria@example.test,other@example.test"],
    ["two addresses on two lines", "maria@example.test\nbcc:other@example.test"],
    ["a space inside", "maria lopez@example.test"],
    ["321 characters", `${"m".repeat(308)}@example.test`],
  ])("refuses %s", (_case, value) => {
    expect(normalizeEmail(value)).toBeNull();
  });

  it("accepts an address of exactly 320 characters", () => {
    expect(normalizeEmail(`${"m".repeat(307)}@example.test`)).toHaveLength(320);
  });
});

describe("boundedText", () => {
  it("trims text, and reads a missing value as empty", () => {
    expect(boundedText("  Maria ", 100)).toBe("Maria");
    expect(boundedText(undefined, 100)).toBe("");
    expect(boundedText(null, 100)).toBe("");
  });

  it("refuses text over the limit and anything that is not text", () => {
    expect(boundedText("m".repeat(100), 100)).toHaveLength(100);
    expect(boundedText("m".repeat(101), 100)).toBeNull();
    expect(boundedText(7, 100)).toBeNull();
    expect(boundedText({ name: "Maria" }, 100)).toBeNull();
  });
});

describe("passwordProblem", () => {
  it("accepts 8 to 128 characters", () => {
    expect(passwordProblem("12345678")).toBeNull();
    expect(passwordProblem("p".repeat(128))).toBeNull();
  });

  it.each([
    ["7 characters", "1234567", "at least 8"],
    ["129 characters", "p".repeat(129), "at most 128"],
    ["a number", 12345678, "at least 8"],
    ["nothing", undefined, "at least 8"],
  ])("refuses %s", (_case, value, reason) => {
    expect(passwordProblem(value)).toContain(reason);
  });
});
