/**
 * Lightweight in-memory rate limiter for sensitive endpoints (login, signup).
 *
 * Keyed by a caller-supplied string (e.g. `login:admin:<ip>`). Uses a fixed-window counter.
 *
 * NOTE: state lives in module memory. On a single warm serverless instance this provides
 * real protection against rapid automated credential-guessing (the common brute-force shape,
 * which hammers from one source). It is NOT a distributed limiter — across many cold/concurrent
 * serverless instances the effective limit is per-instance. For hard guarantees, move this to a
 * shared store (Redis/Upstash, or a Postgres counter). This is a deliberate first line of
 * defense with zero added infrastructure.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the window resets (for Retry-After), when blocked. */
  retryAfterSeconds: number;
  remaining: number;
}

export interface RateLimitOptions {
  /** Max attempts allowed within the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export function rateLimit(key: string, opts: RateLimitOptions, now = Date.now()): RateLimitResult {
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
    return { allowed: true, retryAfterSeconds: 0, remaining: opts.limit - 1 };
  }

  if (existing.count >= opts.limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      remaining: 0,
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0, remaining: opts.limit - existing.count };
}

/** Best-effort client IP from proxy headers (Vercel sets x-forwarded-for). */
export function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return request.headers.get("x-real-ip") ?? "unknown";
}

/** Opportunistically drop expired buckets so the map doesn't grow unbounded. */
function sweep(now = Date.now()): void {
  if (buckets.size < 5000) return;
  for (const [k, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(k);
  }
}

/** Convenience: rate-limit a request by IP for a named action. Returns null if allowed. */
export function enforceRateLimit(
  request: Request,
  action: string,
  opts: RateLimitOptions,
): RateLimitResult | null {
  return enforceRateLimitFor(clientIp(request), action, opts);
}

/**
 * Rate-limit a named action for whoever `who` names: `callerKey(session)` for a signed-in
 * caller, so the limit follows the unit or admin rather than the address they come from.
 * Returns null if allowed.
 */
export function enforceRateLimitFor(
  who: string,
  action: string,
  opts: RateLimitOptions,
): RateLimitResult | null {
  sweep();
  const result = rateLimit(`${action}:${who}`, opts);
  return result.allowed ? null : result;
}

/** Names the signed-in caller for enforceRateLimitFor. */
export function callerKey(session: { type: "unit"; unitId: string } | { type: "admin"; adminId: string }): string {
  return session.type === "unit" ? `unit:${session.unitId}` : `admin:${session.adminId}`;
}
