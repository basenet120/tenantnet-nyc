import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { Resend } from "resend";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { membersWho } from "@/lib/roles";
import { EMAIL_PATTERN } from "@/lib/constants";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { copyEmailHtml, recipientEmailHtml } from "@/lib/report-email";
import { newTrackingToken, openTrackingUrl, wrapLinks } from "@/lib/report-tracking";
import { getSiteUrl } from "@/lib/site-url";

// One problem reported to management, HPD and 311 is three emails.
const REPORT_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 };

// Longest text accepted, in characters. 320 is the longest an email address can be.
const REPORT_LIMITS = { to: 320, subject: 200, message: 10_000 };

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

// How long the report's row may wait for Resend's answer before it is given up.
const SEND_TIMEOUT_MS = 30_000;

/** Resend answered, and did not take the email. */
class Refused extends Error {}

/**
 * A name for the front of a From header. One that holds a character with a meaning there (a
 * comma, an angle bracket, a quote) is quoted, so that it stays part of the name instead of
 * starting another address. Any other name is sent as it is.
 */
function displayName(name: string): string {
  const oneLine = name.replace(/[\r\n]+/g, " ");
  return /[()<>[\]:;@\\,"]/.test(oneLine) ? `"${oneLine.replace(/["\\]/g, "\\$&")}"` : oneLine;
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A report goes out under the building's name with replies to the tenant rep. An admin
  // sends one with a role that holds "reports", which no role on the management side can:
  // that is the other party, and does not get to write as the building's tenants.
  if (session.type === "admin" && !can(session, "reports")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const { to, subject, message, ccTenantRep = true } = (body ?? {}) as Record<string, unknown>;

  if (
    typeof to !== "string" || !to.trim() ||
    typeof subject !== "string" || !subject.trim() ||
    typeof message !== "string" || !message.trim()
  ) {
    return NextResponse.json(
      { error: "Recipient, subject, and message are required" },
      { status: 400 },
    );
  }

  if (subject.length > REPORT_LIMITS.subject || message.length > REPORT_LIMITS.message) {
    return NextResponse.json(
      { error: `Maximum ${REPORT_LIMITS.subject} characters for the subject and ${REPORT_LIMITS.message} for the message` },
      { status: 400 },
    );
  }

  // Validate email
  if (to.length > REPORT_LIMITS.to || !EMAIL_PATTERN.test(to.trim())) {
    return NextResponse.json({ error: "Invalid recipient email" }, { status: 400 });
  }

  // Counted per unit (or admin), after the checks above: a mistyped address costs nothing.
  const limited = enforceRateLimitFor(callerKey(session), "send-report", REPORT_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many reports sent. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  // Get building info and tenant rep for reply-to
  const building = await prisma.building.findUnique({
    where: { id: buildingId },
    select: { name: true, address: true, replyEmail: true },
  });

  if (!building) {
    return NextResponse.json({ error: "Building not found" }, { status: 404 });
  }

  // Whoever reads the building's sent reports gets the replies, and the copy a tenant asks
  // for: the tenant rep. With several, the one who has had the role longest.
  const [tenantRep] = await membersWho(buildingId, "reports");

  const fromAddress = `${displayName(`${building.name} via TENANTNET.NYC`)} <${building.replyEmail ?? "notifications@tenantnet.nyc"}>`;

  // Identify the sender and their email (to send them a copy of the outgoing report)
  let senderLabel: string;
  let senderEmail: string | null = null;
  if (session.type === "admin") {
    senderLabel = session.name ?? session.email;
    senderEmail = session.email;
  } else {
    senderLabel = `Unit ${session.unitLabel}`;
    const unit = await prisma.unit.findUnique({
      where: { id: session.unitId },
      select: { email: true, firstName: true, lastName: true },
    });
    if (unit?.email) {
      senderEmail = unit.email;
      const name = [unit.firstName, unit.lastName].filter(Boolean).join(" ");
      if (name) senderLabel = `${name} (Unit ${session.unitLabel})`;
    }
  }

  // Who gets a copy: always the sender; the tenant rep too when a tenant opts in. Each copy
  // is an email of its own. Nobody is on CC: the recipient's email carries a tracking image
  // and wrapped links, and everyone on a CC line would receive exactly that email.
  const copyTo: string[] = [];
  if (senderEmail) copyTo.push(senderEmail);
  let copyToTenantRep = false;
  if (
    session.type === "unit" &&
    ccTenantRep &&
    tenantRep?.email &&
    tenantRep.email.toLowerCase() !== senderEmail?.toLowerCase()
  ) {
    copyTo.push(tenantRep.email);
    copyToTenantRep = true;
  }

  // Replies go to the tenant rep and the sender, whichever button the recipient presses:
  // with nobody on CC, "reply all" reaches the same people as "reply".
  const replyTo = [...new Set([tenantRep?.email, senderEmail].flatMap((address) => (address ? [address.toLowerCase()] : [])))];

  if (!resend) {
    console.warn("[email] RESEND_API_KEY not set — skipping report email");
    return NextResponse.json({ error: "Email service not configured" }, { status: 503 });
  }

  // The tokens exist in the recipient's email and nowhere else: only their hashes are stored.
  const reportId = randomUUID();
  const text = message.trim();
  const openToken = newTrackingToken();
  const wrapped = wrapLinks(text);

  const email = { from: fromAddress, replyTo: replyTo.length > 0 ? replyTo : undefined, subject: subject.trim() };
  const copyHtml = copyEmailHtml({ building, message: text, senderLabel, recipient: to.trim(), replyTo, reportUrl: `${getSiteUrl()}/reports/${reportId}` });
  const emails = [
    {
      ...email,
      to: to.trim(),
      html: recipientEmailHtml({ building, bodyHtml: wrapped.html, senderLabel, replyTo, imageUrl: openTrackingUrl(openToken.token) }),
    },
    ...copyTo.map((address) => ({ ...email, to: address, html: copyHtml })),
  ];

  try {
    // The report is stored and sent as one step: a report that Resend did not take is not
    // kept, and one that cannot be stored is not sent. The rows are written first, inside a
    // transaction that is only committed once Resend has accepted the emails.
    await prisma.$transaction(
      async (tx) => {
        await tx.report.create({
          data: {
            id: reportId,
            buildingId,
            unitId: session.type === "unit" ? session.unitId : null,
            adminId: session.type === "admin" ? session.adminId : null,
            senderRole: session.type === "admin" ? session.role : null,
            recipient: to.trim(),
            subject: subject.trim(),
            message: text,
            copyToSender: senderEmail !== null,
            copyToTenantRep,
            openTokenHash: openToken.hash,
            links: { create: wrapped.links.map(({ url, tokenHash }) => ({ url, tokenHash })) },
          },
          select: { id: true },
        });

        // One batch, so the recipient's email and the copies are taken or refused together.
        // Resend reports a refusal by returning an error, not by throwing.
        const { error } = await resend.batch.send(emails);
        if (error) throw new Refused(`${error.name}: ${error.message}`);
      },
      // Long enough for Resend to answer: the default would give up after five seconds.
      { timeout: SEND_TIMEOUT_MS },
    );

    return NextResponse.json({ success: true, reportId });
  } catch (err) {
    if (err instanceof Refused) {
      console.error(`[email] Resend refused a report: ${err.message}`);
      return NextResponse.json({ error: "Failed to send email" }, { status: 502 });
    }
    console.error("[email] Failed to send report:", err);
    return NextResponse.json({ error: "Failed to send email" }, { status: 500 });
  }
}
