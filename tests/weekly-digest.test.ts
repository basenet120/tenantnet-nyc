import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as weeklyDigest } from "@/app/api/cron/weekly-digest/route";
import { createAdmin, createBuilding, createPost, createSection, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";

// The route decides who is sent what; the email itself is covered in email.test.ts.
const sendWeeklyDigest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", () => ({ sendWeeklyDigest }));

const SECRET = "a-test-cron-secret";

// The digest reports how many emails Resend accepted: one for each it is handed, unless a test says otherwise.
beforeEach(() => {
  sendWeeklyDigest.mockResolvedValue(1);
});

const digestRequest = (authorization?: string) =>
  apiRequest("/api/cron/weekly-digest", { headers: authorization === undefined ? {} : { authorization } });

describe("GET /api/cron/weekly-digest", () => {
  describe("with CRON_SECRET set", () => {
    beforeEach(() => {
      vi.stubEnv("CRON_SECRET", SECRET);
    });

    it("runs for the secret", async () => {
      const response = await weeklyDigest(digestRequest(`Bearer ${SECRET}`));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sent: 0 });
    });

    it.each([
      ["no Authorization header", undefined],
      ["a wrong secret", "Bearer not-the-secret"],
      ['"Bearer undefined"', "Bearer undefined"],
      ["the secret without the Bearer scheme", SECRET],
      ["a prefix of the secret", `Bearer ${SECRET.slice(0, -1)}`],
    ])("refuses %s", async (_, authorization) => {
      const response = await weeklyDigest(digestRequest(authorization));

      expect(response.status).toBe(401);
    });
  });

  describe.each([
    ["unset", undefined],
    ["empty", ""],
  ])("with CRON_SECRET %s", (_, value) => {
    beforeEach(() => {
      vi.stubEnv("CRON_SECRET", value);
    });

    it.each([
      ['"Bearer undefined"', "Bearer undefined"],
      ['"Bearer "', "Bearer "],
      ['"Bearer"', "Bearer"],
      ["no Authorization header", undefined],
    ])("refuses %s, and sends nothing", async (_, authorization) => {
      const building = await createBuilding();
      await createAdmin("tenant_rep", building.id, { notifyDigest: true });

      const response = await weeklyDigest(digestRequest(authorization));

      expect(response.status).toBe(401);
      expect(sendWeeklyDigest).not.toHaveBeenCalled();
    });
  });

  it("sends each admin the posts of the past week that their role may see", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tenants.example.test");
    const building = await createBuilding({ name: "Digest Building" });
    const section = await createSection(building.id, { name: "Maintenance" });
    const unit = await createUnit(building.id);
    const tenantRep = await createAdmin("tenant_rep", building.id, { notifyDigest: true });
    const mgmtRep = await createAdmin("mgmt_rep", building.id, { notifyDigest: true });
    await createAdmin("tenant_rep", building.id); // has not asked for the digest
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await createPost(section, { unitId: unit.id, title: "Old news", createdAt: eightDaysAgo });
    const recent = await createPost(section, { unitId: unit.id, title: "Hallway light is out" });
    await createPost(section, { unitId: unit.id, title: "Rent strike meeting", visibility: "admin_only" });
    const elsewhere = await createBuilding();
    await createPost(await createSection(elsewhere.id), { title: "In another building" });

    const response = await weeklyDigest(digestRequest(`Bearer ${SECRET}`));

    expect(await response.json()).toEqual({ sent: 2 });
    type Digest = [to: string, posts: { title: string; sectionName: string }[], buildingName: string];
    const sent = new Map(
      (sendWeeklyDigest.mock.calls as Digest[]).map(([to, posts, buildingName]) => [
        to,
        { titles: posts.map((post) => post.title).sort(), sections: [...new Set(posts.map((post) => post.sectionName))], buildingName },
      ]),
    );
    expect(sent.get(tenantRep.email)).toEqual({
      titles: ["Hallway light is out", "Rent strike meeting"],
      sections: ["Maintenance"],
      buildingName: "Digest Building",
    });
    expect(sent.get(mgmtRep.email)).toEqual({
      titles: ["Hallway light is out"],
      sections: ["Maintenance"],
      buildingName: "Digest Building",
    });
    // Each post comes with a link to it on the site this is served from.
    const [, mgmtPosts] = (sendWeeklyDigest.mock.calls as [string, { url: string }[]][]).find(([to]) => to === mgmtRep.email)!;
    expect(mgmtPosts.map((post) => post.url)).toEqual([`https://tenants.example.test/post/${recent.id}`]);
  });

  it("counts only the digests that were sent", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const building = await createBuilding();
    await createAdmin("tenant_rep", building.id, { notifyDigest: true });
    await createAdmin("mgmt_rep", building.id, { notifyDigest: true });
    // What sendWeeklyDigest reports without RESEND_API_KEY, or when Resend refuses.
    sendWeeklyDigest.mockResolvedValue(0);

    const response = await weeklyDigest(digestRequest(`Bearer ${SECRET}`));

    expect(sendWeeklyDigest).toHaveBeenCalledTimes(2);
    expect(await response.json()).toEqual({ sent: 0 });
  });

  it("sends nothing to a system admin, whose account belongs to no building", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    await createAdmin("system_admin", null, { notifyDigest: true });

    const response = await weeklyDigest(digestRequest(`Bearer ${SECRET}`));

    expect(await response.json()).toEqual({ sent: 0 });
    expect(sendWeeklyDigest).not.toHaveBeenCalled();
  });
});
