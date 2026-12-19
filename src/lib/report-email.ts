import { escapeHtml } from "./email";

// The emails a report goes out as. The recipient gets one, with a tracking image and with
// the links of the message wrapped (src/lib/report-tracking.ts). The sender and the tenant
// rep each get a copy of their own with neither: a CC line would hand them the recipient's
// email, tracking and all, and tenants are not tracked.

type Building = { name: string; address: string };

/** What every copy of a report shares: the building's name over the text, a footer under it. */
function frame(building: Building, body: string, footer: string): string {
  return `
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
    <div style="font-size:15px;line-height:1.7;color:#1a1a1a;white-space:pre-wrap;">${body}</div>
    <div style="margin-top:32px;border-top:1px solid #ddd;padding-top:16px;">
      <p style="margin:0;font-size:12px;color:#999;">
        ${footer}
      </p>
    </div>
  </div>
</body>
</html>`.trim();
}

const addresses = (list: string[]) => `<strong>${escapeHtml(list.join(", "))}</strong>`;

/**
 * The email to the report's recipient. `bodyHtml` is the message already escaped, with its
 * links wrapped; `imageUrl` is the address of the tracking image.
 */
export function recipientEmailHtml(report: { building: Building; bodyHtml: string; senderLabel: string; replyTo: string[]; imageUrl: string }): string {
  const { building, replyTo } = report;
  const image = `<img src="${escapeHtml(report.imageUrl)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;" />`;
  return frame(
    building,
    report.bodyHtml,
    `Sent by ${escapeHtml(report.senderLabel)} at ${escapeHtml(building.name)}.<br>
        ${replyTo.length > 0 ? `Reply to this email — responses go to ${addresses(replyTo)}.` : ""}
        ${image}`,
  );
}

/** The copy for the sender or the tenant rep: the message as it was typed, and nothing that tracks. */
export function copyEmailHtml(report: { building: Building; message: string; senderLabel: string; recipient: string; replyTo: string[]; reportUrl: string }): string {
  const { building, replyTo } = report;
  const page = escapeHtml(report.reportUrl);
  return frame(
    building,
    escapeHtml(report.message),
    `Sent by ${escapeHtml(report.senderLabel)} at ${escapeHtml(building.name)}.<br>
        This is a copy of the report sent to ${addresses([report.recipient])}. ${escapeHtml("The recipient's copy is tracked; this one is not.")}<br>
        ${replyTo.length > 0 ? `${escapeHtml("The recipient's replies go to")} ${addresses(replyTo)}.<br>` : ""}
        Where the report stands: <a href="${page}">${page}</a>`,
  );
}
