import { afterResponse } from "@/lib/after-response";
import { enforceRateLimit } from "@/lib/rate-limit";
import { recordOpen, TRACKING_RATE_LIMIT, TRACKING_TOKEN, tooManyRequests, whoAsked } from "@/lib/report-tracking";

// A transparent 1×1 GIF.
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/**
 * The tracking image in the recipient's copy of a sent report. Anyone on the internet can
 * ask for it, so it takes one thing from the caller, a token nobody can guess, and answers
 * every token the same: the image, whether or not the token is one. What the request shows
 * is recorded once the answer has gone out.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  // Counted before anything is looked up, so the refusal says nothing about the token either.
  const limited = enforceRateLimit(request, "report-tracking", TRACKING_RATE_LIMIT);
  if (limited) return tooManyRequests(limited);

  const { token } = await params;
  // Next.js answers a HEAD request with this handler. Asking for headers is not opening.
  if (request.method !== "HEAD" && TRACKING_TOKEN.test(token)) {
    const asker = whoAsked(request.headers);
    await afterResponse(() => recordOpen(token, asker));
  }

  return new Response(PIXEL, {
    headers: {
      "Content-Type": "image/gif",
      "Content-Length": String(PIXEL.length),
      // Asked for again at every opening, by whoever keeps a copy.
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
