import { describe, expect, it } from "vitest";
import { callerKey, clientIp, enforceRateLimit, enforceRateLimitFor, rateLimit } from "@/lib/rate-limit";

// The limiter keeps its counts for the whole file, so every test uses its own key.
const START = 1_000_000;
const threePerMinute = { limit: 3, windowMs: 60_000 };

describe("rateLimit", () => {
  it("allows the limit, then blocks until the window ends", () => {
    const key = "allows-then-blocks";

    expect(rateLimit(key, threePerMinute, START)).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 2 });
    expect(rateLimit(key, threePerMinute, START + 1)).toMatchObject({ allowed: true, remaining: 1 });
    expect(rateLimit(key, threePerMinute, START + 2)).toMatchObject({ allowed: true, remaining: 0 });
    expect(rateLimit(key, threePerMinute, START + 30_000)).toEqual({ allowed: false, retryAfterSeconds: 30, remaining: 0 });
    expect(rateLimit(key, threePerMinute, START + 59_999)).toMatchObject({ allowed: false, retryAfterSeconds: 1 });
    expect(rateLimit(key, threePerMinute, START + 60_000)).toMatchObject({ allowed: true, remaining: 2 });
  });

  it("does not let blocked attempts push the end of the window back", () => {
    const key = "fixed-window";
    for (let attempt = 0; attempt < 3; attempt++) rateLimit(key, threePerMinute, START);
    for (let ms = 1_000; ms < 60_000; ms += 1_000) {
      expect(rateLimit(key, threePerMinute, START + ms).allowed).toBe(false);
    }

    expect(rateLimit(key, threePerMinute, START + 60_000).allowed).toBe(true);
  });

  it("counts every key on its own", () => {
    for (let attempt = 0; attempt < 3; attempt++) rateLimit("separate:a", threePerMinute, START);

    expect(rateLimit("separate:a", threePerMinute, START).allowed).toBe(false);
    expect(rateLimit("separate:b", threePerMinute, START).allowed).toBe(true);
  });
});

describe("clientIp", () => {
  const withHeaders = (headers: Record<string, string>) => new Request("http://localhost:3000/", { headers });

  it("takes the first address in x-forwarded-for", () => {
    expect(clientIp(withHeaders({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "10.0.0.2" }))).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip", () => {
    expect(clientIp(withHeaders({ "x-real-ip": "203.0.113.8" }))).toBe("203.0.113.8");
  });

  it('is "unknown" without either header', () => {
    expect(clientIp(withHeaders({}))).toBe("unknown");
  });
});

describe("enforceRateLimit", () => {
  const from = (ip: string) => new Request("http://localhost:3000/", { headers: { "x-forwarded-for": ip } });
  const twicePerMinute = { limit: 2, windowMs: 60_000 };

  it("returns nothing while the caller is within the limit, then how long to wait", () => {
    expect(enforceRateLimit(from("203.0.113.20"), "enforce", twicePerMinute)).toBeNull();
    expect(enforceRateLimit(from("203.0.113.20"), "enforce", twicePerMinute)).toBeNull();

    const blocked = enforceRateLimit(from("203.0.113.20"), "enforce", twicePerMinute);

    expect(blocked).toMatchObject({ allowed: false, remaining: 0 });
    expect(blocked!.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked!.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("limits each address and each action separately", () => {
    for (let attempt = 0; attempt < 3; attempt++) enforceRateLimit(from("203.0.113.21"), "enforce-separately", twicePerMinute);

    expect(enforceRateLimit(from("203.0.113.21"), "enforce-separately", twicePerMinute)).not.toBeNull();
    expect(enforceRateLimit(from("203.0.113.22"), "enforce-separately", twicePerMinute)).toBeNull();
    expect(enforceRateLimit(from("203.0.113.21"), "another-action", twicePerMinute)).toBeNull();
  });
});

describe("enforceRateLimitFor", () => {
  const twicePerMinute = { limit: 2, windowMs: 60_000 };

  it("limits a signed-in caller whatever address they come from, and each caller on their own", () => {
    const unit = callerKey({ type: "unit", unitId: "unit-1" });
    const admin = callerKey({ type: "admin", adminId: "unit-1" });

    expect(enforceRateLimitFor(unit, "by-caller", twicePerMinute)).toBeNull();
    expect(enforceRateLimitFor(unit, "by-caller", twicePerMinute)).toBeNull();
    expect(enforceRateLimitFor(unit, "by-caller", twicePerMinute)).toMatchObject({ allowed: false, remaining: 0 });

    // An admin and a unit never share a count, even with the same id.
    expect(enforceRateLimitFor(admin, "by-caller", twicePerMinute)).toBeNull();
    expect(enforceRateLimitFor(unit, "another-action-by-caller", twicePerMinute)).toBeNull();
  });
});
