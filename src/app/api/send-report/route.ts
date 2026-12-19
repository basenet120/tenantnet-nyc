import { NextResponse } from "next/server";
import { Resend } from "resend";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { EMAIL_PATTERN } from "@/lib/constants";
import { escapeHtml } from "@/lib/email";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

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

  // A report goes out under the building's name with replies to the tenant rep. A management
  // rep is the other party: they do not get to write as the building's tenants.
  if (session.type === "admin" && session.role === "mgmt_rep") {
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

  // Find the tenant rep for this building to use as reply-to
  const tenantRep = await prisma.admin.findFirst({
    where: { buildingId, role: "tenant_rep" },
    select: { email: true, name: true },
  });

  const replyTo = tenantRep?.email ?? (session.type === "admin" ? session.email : undefined);
  const fromAddress = `${displayName(`${building.name} via TENANTNET.NYC`)} <${building.replyEmail ?? "notifications@tenantnet.nyc"}>`;

  // Identify the sender and their email (to CC them on the outgoing report)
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

  // Build CC list: always CC the sender; optionally CC the tenant rep when a tenant opts in
  const ccList: string[] = [];
  if (senderEmail) ccList.push(senderEmail);
  let copyToTenantRep = false;
  if (
    session.type === "unit" &&
    ccTenantRep &&
    tenantRep?.email &&
    tenantRep.email.toLowerCase() !== senderEmail?.toLowerCase()
  ) {
    ccList.push(tenantRep.email);
    copyToTenantRep = true;
  }

  if (!resend) {
    console.warn("[email] RESEND_API_KEY not set — skipping report email");
    return NextResponse.json({ error: "Email service not configured" }, { status: 503 });
  }

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:0;background-color:#ffffff;color:#1a1a1a;font-family:system-ui,sans-serif;">
  <div style="max-width:600px;margin:0 auto;padding:32px 24px;">
    <div style="border-bottom:2px solid #c45d3e;padding-bottom:12px;margin-bottom:24px;">
      <h1 style="margin:0;font-size:16px;font-weight:900;text-transform:uppercase;letter-spacing:0.08em;color:#1a1a1a;">
        ${escapeHtml(building.name)}
      </h1>
      <p style="margin:4px 0 0;font-size:12px;color:#666;">${escapeHtml(building.address)} &mdash; via TENANTNET.NYC</p>
    </div>
    <div style="font-size:15px;line-height:1.7;color:#1a1a1a;white-space:pre-wrap;">${escapeHtml(message.trim())}</div>
    <div style="margin-top:32px;border-top:1px solid #ddd;padding-top:16px;">
      <p style="margin:0;font-size:12px;color:#999;">
        Sent by ${escapeHtml(senderLabel)} at ${escapeHtml(building.name)}.<br>
        ${ccList.length > 0 ? `CC: <strong>${escapeHtml(ccList.join(", "))}</strong><br>` : ""}
        ${replyTo ? `Reply to this email — responses go to <strong>${escapeHtml(replyTo)}</strong> and the people on CC.` : ""}
      </p>
    </div>
  </div>
</body>
</html>`.trim();

  try {
    // The report is stored and sent as one step: a report that Resend did not take is not
    // kept, and one that cannot be stored is not sent. The row is written first, inside a
    // transaction that is only committed once Resend has accepted the email.
    const report = await prisma.$transaction(
      async (tx) => {
        const stored = await tx.report.create({
          data: {
            buildingId,
            unitId: session.type === "unit" ? session.unitId : null,
            adminId: session.type === "admin" ? session.adminId : null,
            senderRole: session.type === "admin" ? session.role : null,
            recipient: to.trim(),
            subject: subject.trim(),
            message: message.trim(),
            copyToSender: senderEmail !== null,
            copyToTenantRep,
          },
          select: { id: true },
        });

        // Resend reports a refusal by returning an error, not by throwing.
        const { error } = await resend.emails.send({
          from: fromAddress,
          to: to.trim(),
          cc: ccList.length > 0 ? ccList : undefined,
          replyTo: replyTo,
          subject: subject.trim(),
          html,
        });
        if (error) throw new Refused(`${error.name}: ${error.message}`);
        return stored;
      },
      // Long enough for Resend to answer: the default would give up after five seconds.
      { timeout: SEND_TIMEOUT_MS },
    );

    return NextResponse.json({ success: true, reportId: report.id });
  } catch (err) {
    if (err instanceof Refused) {
      console.error(`[email] Resend refused a report: ${err.message}`);
      return NextResponse.json({ error: "Failed to send email" }, { status: 502 });
    }
    console.error("[email] Failed to send report:", err);
    return NextResponse.json({ error: "Failed to send email" }, { status: 500 });
  }
}
