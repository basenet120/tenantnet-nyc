import { NextRequest } from "next/server";

let requests = 0;

/**
 * A request to hand to a route handler. A body is sent as JSON. Each request comes from
 * a new address unless `ip` is given, so the per-address rate limits only apply in the
 * tests that are about them.
 */
export function apiRequest(
  path: string,
  options: { method?: string; body?: unknown; ip?: string; headers?: Record<string, string> } = {},
) {
  const n = ++requests;
  const { body, ip = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}` } = options;
  return new NextRequest(new URL(path, "http://localhost:3000"), {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      "x-forwarded-for": ip,
      ...(body !== undefined && { "content-type": "application/json" }),
      ...options.headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
