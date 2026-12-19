import { afterResponse } from "@/lib/after-response";
import { enforceRateLimit } from "@/lib/rate-limit";
import { findReportLink, recordClick, TRACKING_RATE_LIMIT, TRACKING_TOKEN, tooManyRequests, whoAsked } from "@/lib/report-tracking";
import { getSiteUrl } from "@/lib/site-url";

/**
 * A link in the recipient's copy of a sent report. It redirects to the address that was
 * stored for its token when the report was sent, and never to one taken from the request:
 * nothing of the request is read but the token. A token that stands for no link goes to
 * this site's front page, with the same kind of answer.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const limited = enforceRateLimit(request, "report-tracking", TRACKING_RATE_LIMIT);
  if (limited) return tooManyRequests(limited);

  const { token } = await params;
  const link = TRACKING_TOKEN.test(token) ? await findReportLink(token) : null;
  if (link && request.method !== "HEAD") {
    const asker = whoAsked(request.headers);
    await afterResponse(() => recordClick(link, token, asker));
  }

  return new Response(null, {
    status: 302,
    headers: { Location: link?.url ?? getSiteUrl(), "Cache-Control": "no-store, max-age=0" },
  });
}
