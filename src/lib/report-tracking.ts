import { createHash, randomBytes } from "crypto";
import type { EmailEventKind } from "@/generated/prisma/client";
import { prisma } from "./db";
import { escapeHtml } from "./email";
import { enforceRateLimitFor } from "./rate-limit";
import { getSiteUrl } from "./site-url";

// Open and click tracking of sent reports. The recipient's copy of a report carries an
// invisible image and has its links wrapped; when the image is loaded or a link is
// followed, an event is kept. The copies that go to the sender and the tenant rep carry
// neither: tenants are not tracked.
//
// What is kept about whoever asked is a time, a coarse region and the kind of program.
// Never an IP address and never the user-agent text, in a row or in a log: those could
// point at a person.

// ─── Tokens ──────────────────────────────────────────────

/** What a tracking token looks like: 32 random bytes in URL-safe base64. */
export const TRACKING_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Only the hash of a token is stored: the token itself is in the email and nowhere else. */
export function trackingTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newTrackingToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: trackingTokenHash(token) };
}

/** The address of the tracking image for a token. */
export const openTrackingUrl = (token: string) => `${getSiteUrl()}/r/o/${token}`;

// ─── Links ───────────────────────────────────────────────

/** The most links wrapped in one report. Any further address stays text. */
export const LINK_LIMIT = 20;

const URL_LIMIT = 2000;

export type WrappedLink = { url: string; token: string; tokenHash: string };

/**
 * A report's text as HTML for the recipient's copy: escaped, with each web address turned
 * into a link that passes through this site. `links` is what to store for them: the wrapped
 * link redirects to the address stored here when the report was sent, and to nothing else.
 */
export function wrapLinks(text: string): { html: string; links: WrappedLink[] } {
  const links = new Map<string, WrappedLink>();
  let html = "";
  let from = 0;

  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    // A full stop or a bracket after an address belongs to the sentence, not to the address.
    const written = match[0].replace(/[.,;:!?)\]}]+$/, "");
    const url = webAddress(written);
    if (!url) continue;
    let link = links.get(url);
    if (!link) {
      if (links.size >= LINK_LIMIT) continue;
      const { token, hash } = newTrackingToken();
      link = { url, token, tokenHash: hash };
      links.set(url, link);
    }
    html += escapeHtml(text.slice(from, match.index));
    html += `<a href="${escapeHtml(`${getSiteUrl()}/r/l/${link.token}`)}">${escapeHtml(written)}</a>`;
    from = match.index + written.length;
  }

  return { html: html + escapeHtml(text.slice(from)), links: [...links.values()] };
}

/** `text` as an http or https address in the form a Location header can carry, or null. */
function webAddress(text: string): string | null {
  if (text.length > URL_LIMIT || !URL.canParse(text)) return null;
  const url = new URL(text);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null;
  return url.href;
}

// ─── Who asked ───────────────────────────────────────────

/**
 * The kinds of program that load a tracking image or follow a link:
 * - mail_proxy: a mail provider's servers, fetching for a reader or ahead of one;
 * - mail_app: a mail program on someone's device;
 * - browser: a web browser, which is where webmail is read and where links open;
 * - automated: a scanner, a link preview, a script. Never counted as an open;
 * - unknown: nothing recognizable.
 */
export type AgentClass = "mail_proxy" | "mail_app" | "browser" | "automated" | "unknown";

const AUTOMATED =
  /bot\b|crawl|spider|scan|preview|monitor|sentinel|barracuda|proofpoint|mimecast|symantec|fireeye|forcepoint|sophos|safelinks|urldefense|headless|phantomjs|curl\/|wget|python|java\/|go-http|okhttp|libwww|httpclient|axios|node-fetch|undici|facebookexternalhit|whatsapp/i;
const MAIL_PROXY = /googleimageproxy|ggpht\.com|yahoomailproxy|image ?proxy/i;
const MAIL_APP = /outlook|microsoft office|msoffice|thunderbird|apple ?mail|mailbird|em client|postbox|lotus-notes|airmail/i;
const BROWSER = /(firefox|chrome|safari|edg|opr|crios|fxios)\//i;

/** The class of a user-agent header. The text itself is never stored: only this word is. */
export function agentClass(userAgent: string | null): AgentClass {
  const text = (userAgent ?? "").slice(0, 512).trim();
  if (!text) return "unknown";
  if (AUTOMATED.test(text)) return "automated";
  // Apple's Mail Privacy Protection fetches through relays that say this and nothing more.
  if (MAIL_PROXY.test(text) || text === "Mozilla/5.0") return "mail_proxy";
  if (MAIL_APP.test(text)) return "mail_app";
  if (BROWSER.test(text)) return "browser";
  // A web view without a browser's name: the mail program on a Mac or a phone.
  if (/applewebkit/i.test(text)) return "mail_app";
  return "unknown";
}

/**
 * A country and, when known, its state or province: "US-NY", "DE". From the geolocation
 * headers Vercel adds, and only on Vercel: anywhere else a header of that name is whatever
 * the caller sent. Nothing finer is read: not the city, the postal code or the coordinates.
 */
export function coarseRegion(headers: Headers): string | null {
  if (!process.env.VERCEL) return null;
  const country = headers.get("x-vercel-ip-country") ?? "";
  if (!/^[A-Z]{2}$/.test(country)) return null;
  const region = headers.get("x-vercel-ip-country-region") ?? "";
  return /^[A-Z0-9]{1,3}$/.test(region) ? `${country}-${region}` : country;
}

export type Asker = { agentClass: AgentClass; region: string | null };

/** All that is kept of a request to a tracking address. Read before the response is sent. */
export function whoAsked(headers: Headers): Asker {
  return { agentClass: agentClass(headers.get("user-agent")), region: coarseRegion(headers) };
}

// ─── The two public addresses ────────────────────────────

/** For /r/o/[token] and /r/l/[token] together, per client address. */
export const TRACKING_RATE_LIMIT = { limit: 120, windowMs: 60 * 1000 };

/** The refusal of a caller over that limit: no body, the same for every token. */
export function tooManyRequests(limited: { retryAfterSeconds: number }): Response {
  return new Response(null, { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } });
}

// ─── Events ──────────────────────────────────────────────

// An image that is loaded over and over, or a token passed around, must not fill the table.
// The first limit is per server instance, like every limit in rate-limit.ts; the second is
// in the database and holds whatever happens.
const EVENTS_PER_TOKEN = { limit: 30, windowMs: 60 * 60 * 1000 };
export const EVENTS_PER_REPORT = 500;

/** The wrapped link a token stands for, or null. */
export function findReportLink(token: string) {
  return prisma.reportLink.findUnique({ where: { tokenHash: trackingTokenHash(token) }, select: { id: true, reportId: true, url: true } });
}

/** Records that the tracking image of a report was loaded, if `token` is that of a report. */
export async function recordOpen(token: string, asker: Asker): Promise<void> {
  const tokenHash = trackingTokenHash(token);
  await recordEvent(tokenHash, asker, async () => {
    const report = await prisma.report.findUnique({ where: { openTokenHash: tokenHash }, select: { id: true } });
    return report && { kind: "open", reportId: report.id, linkId: null };
  });
}

/** Records that a wrapped link was followed. */
export async function recordClick(link: { id: string; reportId: string }, token: string, asker: Asker): Promise<void> {
  await recordEvent(trackingTokenHash(token), asker, async () => ({ kind: "click", reportId: link.reportId, linkId: link.id }));
}

type EventSubject = { kind: EmailEventKind; reportId: string; linkId: string | null };

/**
 * Keeps one event, and moves a report that was only "sent" to "opened", unless a machine
 * asked. Never throws and returns nothing: what the caller is answered never depends on it.
 */
async function recordEvent(tokenHash: string, asker: Asker, find: () => Promise<EventSubject | null>): Promise<void> {
  try {
    if (enforceRateLimitFor(tokenHash, "email-event", EVENTS_PER_TOKEN)) return;
    const subject = await find();
    if (!subject) return;

    await prisma.$transaction(async (tx) => {
      if ((await tx.emailEvent.count({ where: { reportId: subject.reportId } })) >= EVENTS_PER_REPORT) return;
      await tx.emailEvent.create({ data: { ...subject, region: asker.region, agentClass: asker.agentClass } });
      // A status marked by hand is left alone: the report has moved on.
      if (asker.agentClass !== "automated") {
        await tx.report.updateMany({ where: { id: subject.reportId, status: "sent" }, data: { status: "opened" } });
      }
    });
  } catch (err) {
    // Nothing of the request is logged: not the token, not who asked.
    console.error(`[tracking] An event could not be recorded: ${err instanceof Error ? err.name : "unknown error"}`);
  }
}
