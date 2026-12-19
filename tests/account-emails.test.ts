import { beforeEach, describe, expect, it, vi } from "vitest";

// What each email says is covered in email.test.ts. Here: when the route sends it.
const emails = vi.hoisted(() => ({
  sendWelcomeEmail: vi.fn(),
  sendMgmtRepInvite: vi.fn(),
  sendTenantRepInvite: vi.fn(),
  sendBuildingSignupConfirmation: vi.fn(),
}));
vi.mock("@/lib/email", () => emails);

// after() keeps the work it is given until runAfterResponse(), which stands for the moment
// the response has gone out.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (await import("./helpers/after-response")).after,
}));

import { POST as inviteMgmtRep } from "@/app/api/admin/invite-mgmt/route";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { POST as signUp } from "@/app/api/building-signup/route";
import { POST as register } from "@/app/api/register/route";
import { cheapPasswordHashing } from "./helpers/accounts";
import { afterResponseTasks, forgetAfterResponse, runAfterResponse } from "./helpers/after-response";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

cheapPasswordHashing();

const PASSWORD = "a-test-password";

// Each route is called the way its own test file calls it, by the caller it is for.
const ROUTES = {
  "POST /api/register": {
    email: emails.sendWelcomeEmail,
    sentWith: ["maria@example.test", "Maria", "3B"],
    request: async () => {
      const building = await createBuilding();
      await signInAsUnit(await createUnit(building.id, { label: "3B", isRegistered: false }));
      return register(
        apiRequest("/api/register", { body: { firstName: "Maria", email: "maria@example.test", username: "maria_l", password: PASSWORD } }),
      );
    },
  },
  "POST /api/admin/invite-mgmt": {
    email: emails.sendMgmtRepInvite,
    sentWith: ["manager@example.test", "449 West 125th Street", expect.any(String)],
    request: async () => {
      const building = await createBuilding({ name: "449 West 125th Street" });
      await signInAsAdmin(await createAdmin("tenant_rep", building.id));
      return inviteMgmtRep(apiRequest("/api/admin/invite-mgmt", { body: { email: "manager@example.test" } }));
    },
  },
  "POST /api/admin/system/onboard": {
    email: emails.sendTenantRepInvite,
    sentWith: ["rep@example.test", "1 First Street", PASSWORD],
    request: async () => {
      await signInAsAdmin(await createAdmin("system_admin", null));
      return onboard(
        apiRequest("/api/admin/system/onboard", {
          body: { address: "1 First Street", borough: "manhattan", zip: "10027", floors: 2, totalUnits: 4, tenantRepEmail: "rep@example.test", tenantRepPassword: PASSWORD },
        }),
      );
    },
  },
  "POST /api/building-signup": {
    email: emails.sendBuildingSignupConfirmation,
    sentWith: ["ada@example.test"],
    request: () =>
      signUp(apiRequest("/api/building-signup", { body: { address: "449 West 125th Street", contactName: "Ada Tenant", contactEmail: "ada@example.test" } })),
  },
};

beforeEach(forgetAfterResponse);

// An email that is started and not waited for can be cut off: a serverless platform may
// freeze the function as soon as the response has gone out. after() keeps the function
// alive until the work it was handed has settled.
describe.each(Object.entries(ROUTES))("%s", (_route, { email, sentWith, request }) => {
  it("answers first and sends its email once the response has gone out", async () => {
    const response = await request();

    expect(response.status).toBe(200);
    expect(email).not.toHaveBeenCalled();
    expect(afterResponseTasks()).toBe(1);

    await runAfterResponse();

    expect(email.mock.calls).toEqual([sentWith]);
  });

  it("is kept alive until the email has been handed over", async () => {
    let handedOver = false;
    email.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      handedOver = true;
    });

    await request();
    await runAfterResponse();

    expect(handedOver).toBe(true);
  });
});
