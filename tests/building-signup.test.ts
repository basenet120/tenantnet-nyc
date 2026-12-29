import { describe, expect, it, vi } from "vitest";
import { POST as signUp } from "@/app/api/building-signup/route";
import { prisma } from "@/lib/db";
import { apiRequest } from "./helpers/request";

// The route decides whether a confirmation is sent; the email itself is covered in email.test.ts.
const sendBuildingSignupConfirmation = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", () => ({ sendBuildingSignupConfirmation }));

const SIGNUP = {
  address: "449 West 125th Street",
  borough: "manhattan",
  zip: "10027",
  contactName: "Ada Tenant",
  contactEmail: "ada@example.test",
  contactPhone: "212-555-0100",
  unitCount: 17,
  message: "We would like a forum for our building.",
};

const signupRequest = (change: Record<string, unknown> = {}, ip?: string) =>
  apiRequest("/api/building-signup", { body: { ...SIGNUP, ...change }, ip });

describe("POST /api/building-signup", () => {
  it("stores the request and confirms it by email", async () => {
    const response = await signUp(signupRequest());

    expect(response.status).toBe(200);
    expect(await prisma.buildingSignup.findMany()).toMatchObject([{ ...SIGNUP, status: "pending" }]);
    // The confirmation is sent to an address nobody has verified, so it is given nothing the requester typed.
    expect(sendBuildingSignupConfirmation.mock.calls).toEqual([["ada@example.test"]]);
  });

  it("needs only an address, a name and an email", async () => {
    const response = await signUp(apiRequest("/api/building-signup", { body: { address: " 1 Test Street ", contactName: "Ada", contactEmail: "ada@example.test" } }));

    expect(response.status).toBe(200);
    expect(await prisma.buildingSignup.findMany()).toMatchObject([
      { address: "1 Test Street", borough: null, zip: null, contactPhone: null, unitCount: null, message: null },
    ]);
  });

  it.each([
    ["an address of 201 characters", { address: "a".repeat(201) }],
    ["a name of 101 characters", { contactName: "n".repeat(101) }],
    ["an email of 321 characters", { contactEmail: `${"e".repeat(308)}@example.test` }],
    ["an email that is not an address", { contactEmail: "not-an-address" }],
    ["an email with a display name around it", { contactEmail: "x<victim@example.test>" }],
    ["two emails", { contactEmail: "one@example.test,two@example.test" }],
    ["an email with a trailing dot", { contactEmail: "victim@example.test." }],
    ["a phone number of 31 characters", { contactPhone: "5".repeat(31) }],
    ["a zip code of 11 characters", { zip: "1".repeat(11) }],
    ["a message of 2,001 characters", { message: "m".repeat(2_001) }],
    ["a borough that does not exist", { borough: "atlantis" }],
    ["a unit count that is not a whole number", { unitCount: 17.5 }],
    ["a unit count of zero", { unitCount: 0 }],
    ["a unit count above 10,000", { unitCount: 10_001 }],
    ["a unit count that is text", { unitCount: "17" }],
    ["an address that is not text", { address: { street: "x" } }],
    ["a name that is not text", { contactName: ["Ada"] }],
    ["a message that is not text", { message: 42 }],
    ["a blank address", { address: "   " }],
  ])("refuses %s, storing and sending nothing", async (_, change) => {
    const response = await signUp(signupRequest(change));

    expect(response.status).toBe(400);
    expect(await prisma.buildingSignup.count()).toBe(0);
    expect(sendBuildingSignupConfirmation).not.toHaveBeenCalled();
  });

  it("takes every field at its longest", async () => {
    const response = await signUp(
      signupRequest({
        address: "a".repeat(200),
        contactName: "n".repeat(100),
        contactEmail: `${"e".repeat(307)}@example.test`,
        contactPhone: "5".repeat(30),
        zip: "1".repeat(10),
        message: "m".repeat(2_000),
        unitCount: 10_000,
      }),
    );

    expect(response.status).toBe(200);
  });

  it("refuses a body that is not JSON", async () => {
    expect((await signUp(apiRequest("/api/building-signup", { method: "POST" }))).status).toBe(400);
  });

  it("takes five requests an hour from one address, then asks it to wait", async () => {
    const ip = "203.0.113.40";
    for (let n = 0; n < 5; n++) {
      expect((await signUp(signupRequest({ contactEmail: `person-${n}@example.test` }, ip))).status).toBe(200);
    }

    const blocked = await signUp(signupRequest({ contactEmail: "person-5@example.test" }, ip));
    const elsewhere = await signUp(signupRequest({ contactEmail: "person-6@example.test" }, "203.0.113.41"));

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(elsewhere.status).toBe(200);
    expect(await prisma.buildingSignup.count()).toBe(6);
    expect(sendBuildingSignupConfirmation).toHaveBeenCalledTimes(6);
  });

  it("emails one person at most three confirmations a day, whatever addresses the requests come from", async () => {
    const victim = "victim@example.test";
    for (let n = 0; n < 3; n++) {
      expect((await signUp(signupRequest({ contactEmail: victim }))).status).toBe(200);
    }

    const blocked = await signUp(signupRequest({ contactEmail: "Victim@Example.test" }));

    expect(blocked.status).toBe(429);
    expect(await prisma.buildingSignup.count()).toBe(3);
    expect(sendBuildingSignupConfirmation).toHaveBeenCalledTimes(3);
  });

  it("counts the +tag spellings of one inbox as one person", async () => {
    for (const contactEmail of ["inbox+1@example.test", "inbox+2@example.test", "Inbox+three@Example.test"]) {
      expect((await signUp(signupRequest({ contactEmail }))).status).toBe(200);
    }

    expect((await signUp(signupRequest({ contactEmail: "inbox@example.test" }))).status).toBe(429);
    expect((await signUp(signupRequest({ contactEmail: "inbox+4@example.test" }))).status).toBe(429);
    expect(sendBuildingSignupConfirmation).toHaveBeenCalledTimes(3);
  });
});
