import { describe, expect, it } from "vitest";
import { calendarDay, newYorkLocal, newYorkMoment } from "@/lib/new-york-time";
import { fromWeight, hasQuorum, isCarried, outcomeOf, toWeight, type Weight } from "@/lib/votes";
import { MAJORITY_RULES, type Majority } from "@/lib/governance-limits";

// The arithmetic of a vote, and the two dates a request can name. No database.

const units = (count: number): Weight => BigInt(count) * BigInt(10_000);
const count = (yes: number, no: number, abstain = 0) => ({ yes: units(yes), no: units(no), abstain: units(abstain) });
const defaults = { quorumPercent: 50, majorityRule: "more_than_half" } as const;

describe("the quorum", () => {
  it.each([
    // voted, eligible, percent, met
    [8, 17, 50, false],
    [9, 17, 50, true],
    [8, 16, 50, true],
    [7, 16, 50, false],
    [1, 1, 50, true],
    [0, 1, 50, false],
    [0, 0, 50, false],
    [0, 0, 10, false],
    [17, 17, 100, true],
    [16, 17, 100, false],
    // A third of 17 is 5.61 units at 33 percent: five are too few.
    [5, 17, 33, false],
    [6, 17, 33, true],
    // 10 percent of 30 is exactly three.
    [3, 30, 10, true],
    [2, 30, 10, false],
  ])("%i of %i units at %i percent: %s", (voted, eligible, percent, met) => {
    expect(hasQuorum(units(voted), units(eligible), percent)).toBe(met);
  });
});

describe("the majority", () => {
  const table: [Majority, number, number, boolean][] = [
    ["more_than_half", 1, 0, true],
    ["more_than_half", 0, 1, false],
    ["more_than_half", 4, 4, false],
    ["more_than_half", 5, 4, true],
    ["more_than_half", 0, 0, false],
    ["two_thirds", 2, 1, true],
    ["two_thirds", 4, 2, true],
    ["two_thirds", 3, 2, false],
    ["two_thirds", 7, 4, false],
    ["two_thirds", 0, 0, false],
    ["three_quarters", 3, 1, true],
    ["three_quarters", 5, 2, false],
    ["three_quarters", 6, 2, true],
    ["three_quarters", 0, 0, false],
  ];
  it.each(table)("%s with %i for and %i against: %s", (rule, yes, no, carried) => {
    expect(isCarried(count(yes, no), rule)).toBe(carried);
  });
});

describe("what a vote decided", () => {
  it("abstentions make the quorum and are neither for nor against", () => {
    expect(outcomeOf(count(1, 0, 8), units(17), defaults)).toBe("passed");
    expect(outcomeOf(count(1, 0, 7), units(17), defaults)).toBe("no_quorum");
    expect(outcomeOf(count(1, 1, 7), units(17), defaults)).toBe("failed");
  });

  it("is a motion that did not pass when everyone abstained, whatever the majority", () => {
    for (const majorityRule of MAJORITY_RULES) expect(outcomeOf(count(0, 0, 17), units(17), { quorumPercent: 50, majorityRule })).toBe("failed");
  });

  it("is nothing without a quorum, however clear the count, and nothing with nobody to vote", () => {
    expect(outcomeOf(count(8, 0), units(17), defaults)).toBe("no_quorum");
    expect(outcomeOf(count(0, 0), units(17), defaults)).toBe("no_quorum");
    expect(outcomeOf(count(0, 0), units(0), defaults)).toBe("no_quorum");
  });

  it("is exact where a floating-point number is not", () => {
    // 0.1 + 0.2 of 0.6 is half, and as floats is a little more than 0.3.
    const tenths = (n: number) => toWeight({ toFixed: () => `0.${n}000` });
    expect(tenths(1) + tenths(2)).toBe(tenths(3));
    expect(isCarried({ yes: tenths(1) + tenths(2), no: tenths(3) }, "more_than_half")).toBe(false);
    // 33.3333 percent for and 16.6667 against is short of two thirds by a hair.
    expect(isCarried({ yes: BigInt(333_333), no: BigInt(166_667) }, "two_thirds")).toBe(false);
    expect(isCarried({ yes: BigInt(333_334), no: BigInt(166_667) }, "two_thirds")).toBe(true);
  });
});

describe("a weight", () => {
  it.each([["0.0000", 0], ["0.0001", 1], ["1.0000", 10_000], ["2.5312", 25_312], ["1234567.8900", 12_345_678_900]])("%s is stored and read as it is", (text, weight) => {
    expect(toWeight({ toFixed: () => text })).toBe(BigInt(weight));
    expect(fromWeight(BigInt(weight))).toBe(text);
  });
});

describe("a time in New York", () => {
  it("is the clock's in winter and in summer", () => {
    expect(newYorkMoment("2027-01-12T19:00")?.toISOString()).toBe("2027-01-13T00:00:00.000Z");
    expect(newYorkMoment("2027-07-12T19:00")?.toISOString()).toBe("2027-07-12T23:00:00.000Z");
    expect(newYorkLocal(new Date("2027-01-13T00:00:00Z"))).toBe("2027-01-12T19:00");
    expect(newYorkLocal(new Date("2027-01-12T05:00:00Z"))).toBe("2027-01-12T00:00");
  });

  it("is right on both sides of the hour the clock skips in March, and takes the hour that comes twice in November as the first", () => {
    expect(newYorkMoment("2027-03-14T01:59")?.toISOString()).toBe("2027-03-14T06:59:00.000Z");
    expect(newYorkMoment("2027-03-14T03:00")?.toISOString()).toBe("2027-03-14T07:00:00.000Z");
    expect(newYorkMoment("2027-11-07T00:59")?.toISOString()).toBe("2027-11-07T04:59:00.000Z");
    expect(newYorkMoment("2027-11-07T01:30")?.toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(newYorkMoment("2027-11-07T02:00")?.toISOString()).toBe("2027-11-07T07:00:00.000Z");
  });

  it.each([["the hour the clock skips in March", "2027-03-14T02:30"], ["no such day", "2027-02-30T10:00"], ["no such hour", "2027-01-12T25:00"], ["a zone of its own", "2027-01-12T19:00Z"], ["words", "tomorrow"], ["nothing", undefined], ["a number", 7]])(
    "is not %s",
    (_, value) => {
      expect(newYorkMoment(value)).toBeNull();
    },
  );

  it("knows a day of the calendar", () => {
    expect(calendarDay("2026-11-01")?.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    for (const value of ["2026-02-30", "2026-13-01", "2026-1-1", "1926-01-01", "", null, 20261101]) expect(calendarDay(value)).toBeNull();
  });
});
