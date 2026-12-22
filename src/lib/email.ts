import { Resend } from "resend";
import { MESSAGES_PATH } from "./message-limits";
import { getSiteUrl } from "./site-url";

// The client, sender and page frame are exported for modules that send their own emails.
export const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

export const FROM_ADDRESS =
  "TENANTNET.NYC <notifications@tenantnet.nyc>";

/**
 * Makes a value safe to put into the HTML of an email, as text or inside a quoted attribute.
 * Every value a template interpolates goes through this: names, titles, labels and
 * addresses are typed by people, and unescaped they would be markup in the reader's inbox.
 * Subjects are plain text and are not escaped.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const esc = escapeHtml;

export function wrapHtml(content: string): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body style="margin:0;padding:0;background-color:#1a1a1a;color:#f5f0eb;font-family:'DM Sans',system-ui,sans-serif;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="border-bottom:2px solid #c45d3e;padding-bottom:12px;margin-bottom:24px;">
      <h1 style="margin:0;font-size:18px;font-weight:900;text-transform:uppercase;letter-spacing:0.08em;color:#f5f0eb;font-family:'Archivo Black',Impact,sans-serif;">
        TENANTNET.NYC
      </h1>
    </div>
    ${content}
    <div style="margin-top:32px;border-top:1px solid #3a3a3a;padding-top:16px;">
      <p style="margin:0;font-size:12px;color:#a8a29e;">
        You received this because you are associated with TENANTNET.NYC.
      </p>
    </div>
  </div>
</body>
</html>`.trim();
}

type Message = { to: string; subject: string; html: string };

// The most emails Resend takes in one batch call.
const BATCH_SIZE = 100;

/**
 * Hands emails to Resend and returns how many it accepted. Every message has one recipient,
 * so nobody is shown another person's address; several messages go in one batch call,
 * because Resend limits how many calls it takes per second.
 *
 * Never throws. Resend reports a refusal (an unverified domain, a spent quota, a bad
 * address) by returning `{ error }` rather than throwing: both that and a thrown error are
 * logged, and neither counts as sent.
 */
async function deliver(kind: string, messages: Message[]): Promise<number> {
  if (messages.length === 0) return 0;

  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipping ${kind}`);
    // On a developer's machine, show what would have gone out. Never in production: these are people's addresses.
    if (process.env.NODE_ENV === "development") {
      for (const { to, subject, html } of messages) {
        const links = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
        console.info(`[email] would send ${kind}: ${JSON.stringify({ to, subject, links })}`);
      }
    }
    return 0;
  }

  let accepted = 0;
  try {
    for (let start = 0; start < messages.length; start += BATCH_SIZE) {
      const batch = messages.slice(start, start + BATCH_SIZE).map(({ to, subject, html }) => ({
        from: FROM_ADDRESS,
        to,
        // A title can hold a line break; a subject cannot.
        subject: subject.replace(/[\r\n]+/g, " "),
        html,
      }));
      const { error } = batch.length === 1 ? await resend.emails.send(batch[0]) : await resend.batch.send(batch);
      if (error) {
        console.error(`[email] Resend refused ${kind}: ${error.name}: ${error.message}`);
      } else {
        accepted += batch.length;
      }
    }
  } catch (err) {
    console.error(`[email] Failed to send ${kind}:`, err);
  }
  return accepted;
}

/** The line under a notification that says why it came and where to turn it off. */
function manageNote(reason: string, path: string): string {
  return `
        <p style="margin:16px 0 0;font-size:12px;color:#a8a29e;">
          ${reason} <a href="${esc(`${getSiteUrl()}${path}`)}" style="color:#d4795f;">Change your notification settings</a>.
        </p>`;
}

export async function sendWelcomeEmail(
  to: string,
  firstName: string,
  unitLabel: string,
) {
  return deliver("welcome email", [{
    to,
    subject: `Welcome to TENANTNET.NYC, ${firstName}!`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Welcome Home
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          Hey ${esc(firstName)} — we're excited to have you join our building's community.
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:20px;margin-bottom:24px;">
          <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:0.15em;color:#a8a29e;">Your Unit</p>
          <p style="margin:0;font-size:22px;font-weight:900;color:#f5f0eb;font-family:'Archivo Black',Impact,sans-serif;">${esc(unitLabel)}</p>
        </div>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;line-height:1.6;">
          TENANTNET.NYC is your building's private forum. Report maintenance issues, document landlord disputes, stay informed with bulletins, and connect with your neighbors.
        </p>
        <a href="${esc(`${getSiteUrl()}/dashboard`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
          Go to Your Dashboard
        </a>
      `),
  }]);
}

/**
 * What an email about a new post holds: who posted, in which section, the title and a link.
 * Never the post's text: that is read on the site, by someone who has signed in.
 */
function newPostHtml(heading: string, authorLabel: string, postTitle: string, sectionName: string, postUrl: string, note: string, audience = "") {
  return wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:20px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          ${heading}
        </h2>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          <strong style="color:#f5f0eb;">${esc(authorLabel)}</strong> posted in <strong style="color:#d4795f;">${esc(sectionName)}</strong>${audience && `<br>${esc(audience)}`}
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:16px;margin-bottom:24px;">
          <p style="margin:0;font-size:16px;font-weight:700;color:#f5f0eb;">${esc(postTitle)}</p>
        </div>
        <a href="${esc(postUrl)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:10px 20px;text-decoration:none;">
          View Post
        </a>${note}
      `);
}

/**
 * A tenant's post, to the units that asked to hear of new posts. One email for each address
 * in `to`. `toNamedUnits`: the post is for the units its author chose, and says so.
 */
export async function sendNewPostNotification(
  to: string[],
  authorLabel: string,
  postTitle: string,
  sectionName: string,
  postUrl: string,
  toNamedUnits = false,
) {
  const subject = toNamedUnits ? `New post for your unit in ${sectionName}: ${postTitle}` : `New post in ${sectionName}: ${postTitle}`;
  const html = newPostHtml(
    "New Post",
    authorLabel,
    postTitle,
    sectionName,
    postUrl,
    manageNote("You receive this because new-post emails are on for your unit.", "/settings"),
    toNamedUnits ? "Only your unit and the other units its author chose can read this post." : "",
  );
  return deliver("new-post notification", to.map((address) => ({ to: address, subject, html })));
}

/** An admin's post, to the units that asked to hear of bulletins. One email for each address in `to`. */
export async function sendBulletinNotification(
  to: string[],
  authorLabel: string,
  postTitle: string,
  sectionName: string,
  postUrl: string,
) {
  const subject = `New bulletin: ${postTitle}`;
  const html = newPostHtml(
    "New Bulletin",
    authorLabel,
    postTitle,
    sectionName,
    postUrl,
    manageNote("You receive this because bulletin emails are on for your unit.", "/settings"),
  );
  return deliver("bulletin notification", to.map((address) => ({ to: address, subject, html })));
}

export async function sendCommentNotification(
  to: string,
  commenterLabel: string,
  postTitle: string,
  postUrl: string,
) {
  return deliver("comment notification", [{
    to,
    subject: `${commenterLabel} commented on "${postTitle}"`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:20px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          New Comment
        </h2>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          <strong style="color:#f5f0eb;">${esc(commenterLabel)}</strong> commented on your post
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:16px;margin-bottom:24px;">
          <p style="margin:0;font-size:16px;font-weight:700;color:#f5f0eb;">${esc(postTitle)}</p>
        </div>
        <a href="${esc(postUrl)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:10px 20px;text-decoration:none;">
          View Post
        </a>${manageNote("You receive this because comment emails are on for your unit.", "/settings")}
      `),
  }]);
}

/** `oldStatus` is null for a post that had no status until now. */
export async function sendStatusChangeNotification(
  to: string,
  postTitle: string,
  oldStatus: string | null,
  newStatus: string,
  postUrl: string,
) {
  const from = oldStatus
    ? `<span style="color:#a8a29e;text-transform:uppercase;">${esc(oldStatus)}</span>
            <span style="color:#a8a29e;margin:0 8px;">&rarr;</span>`
    : "";
  return deliver("status-change notification", [{
    to,
    subject: `Status updated: "${postTitle}" is now ${newStatus}`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:20px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Status Update
        </h2>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          Your post status has changed
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:16px;margin-bottom:24px;">
          <p style="margin:0 0 8px;font-size:16px;font-weight:700;color:#f5f0eb;">${esc(postTitle)}</p>
          <p style="margin:0;font-size:13px;">
            ${from}
            <span style="color:#d4a843;font-weight:700;text-transform:uppercase;">${esc(newStatus)}</span>
          </p>
        </div>
        <a href="${esc(postUrl)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:10px 20px;text-decoration:none;">
          View Post
        </a>${manageNote("You receive this because status emails are on for your unit.", "/settings")}
      `),
  }]);
}

export async function sendMgmtRepInvite(
  to: string,
  buildingName: string,
  tempPassword: string,
) {
  return deliver("mgmt rep invite", [{
    to,
    subject: `You've been invited to TENANTNET.NYC — ${buildingName}`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Management Rep Invite
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          You've been invited as a management representative for <strong>${esc(buildingName)}</strong> on TENANTNET.NYC.
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:20px;margin-bottom:24px;">
          <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:0.15em;color:#a8a29e;">Your Temporary Password</p>
          <p style="margin:0;font-size:18px;font-weight:700;color:#f5f0eb;font-family:monospace;">${esc(tempPassword)}</p>
          <p style="margin:8px 0 0;font-size:12px;color:#a8a29e;">Please change this after your first login.</p>
        </div>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          As a management rep, you can read the posts that are open to management and comment on them, helping maintain open communication with tenants.
        </p>
        <a href="${esc(`${getSiteUrl()}/admin/login`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
          Sign In
        </a>
      `),
  }]);
}

/** An admin account was made for `to`, with a role other than the management rep's: the role, the building and the password. */
export async function sendAdminInvite(
  to: string,
  buildingName: string,
  roleName: string,
  tempPassword: string,
) {
  return deliver("admin invite", [{
    to,
    subject: `You've been invited to TENANTNET.NYC — ${buildingName}`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Admin Invite
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          You've been given the role <strong>${esc(roleName)}</strong> for <strong>${esc(buildingName)}</strong> on TENANTNET.NYC.
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:20px;margin-bottom:24px;">
          <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:0.15em;color:#a8a29e;">Your Temporary Password</p>
          <p style="margin:0;font-size:18px;font-weight:700;color:#f5f0eb;font-family:monospace;">${esc(tempPassword)}</p>
          <p style="margin:8px 0 0;font-size:12px;color:#a8a29e;">Please change this after your first login.</p>
        </div>
        <a href="${esc(`${getSiteUrl()}/admin/login`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
          Sign In
        </a>
      `),
  }]);
}

/**
 * An admin account that already existed was given a role in one more building. It carries
 * no password: the account has one, and this goes to an address nobody has checked again.
 */
export async function sendRoleAddedEmail(
  to: string,
  buildingName: string,
  roleName: string,
) {
  return deliver("role added", [{
    to,
    subject: `You have been given a role on TENANTNET.NYC — ${buildingName}`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          A New Role
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          Your admin account now has the role <strong>${esc(roleName)}</strong> for <strong>${esc(buildingName)}</strong> on TENANTNET.NYC.
        </p>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          Sign in with the address and the password you already use. If you have a role in more than one building, the building switcher on the admin pages takes you from one to another.
        </p>
        <a href="${esc(`${getSiteUrl()}/admin/login`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
          Sign In
        </a>
      `),
  }]);
}

/**
 * That there is a message, for an account that asked to be told. It says nothing else, and in
 * particular not from whom: an inbox is read by more people than messages are.
 */
export async function sendMessageNotice(to: string) {
  return deliver("message notice", [{
    to,
    subject: "You have a message on TENANTNET.NYC",
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          A New Message
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          There is a message for you on TENANTNET.NYC. It can only be read on the site, in a browser where you turned messages on.
        </p>
        <a href="${esc(`${getSiteUrl()}${MESSAGES_PATH}`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
          Open Messages
        </a>
        <p style="margin:16px 0 0;font-size:12px;color:#a8a29e;">
          You asked for this email, which comes at most once a day. You can turn it off on the messages page.
        </p>
      `),
  }]);
}

export async function sendTenantRepInvite(
  to: string,
  buildingName: string,
  tempPassword: string,
) {
  return deliver("tenant rep invite", [{
    to,
    subject: `Your building is on TENANTNET.NYC — ${buildingName}`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Tenant Rep Account
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          <strong>${esc(buildingName)}</strong> has been set up on TENANTNET.NYC. You are the building's Tenant Representative.
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:20px;margin-bottom:24px;">
          <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:0.15em;color:#a8a29e;">Your Login Credentials</p>
          <p style="margin:0;font-size:14px;color:#f5f0eb;">Email: <strong>${esc(to)}</strong></p>
          <p style="margin:4px 0 0;font-size:14px;color:#f5f0eb;">Password: <strong style="font-family:monospace;">${esc(tempPassword)}</strong></p>
          <p style="margin:8px 0 0;font-size:12px;color:#a8a29e;">Please change your password after first login.</p>
        </div>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          As Tenant Rep, you can manage units, sections, moderate posts, and invite management representatives.
        </p>
        <a href="${esc(`${getSiteUrl()}/admin/login`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
          Sign In
        </a>
      `),
  }]);
}

/**
 * Sent to an address typed into a public form, which may be anyone's. It therefore repeats
 * nothing from the request: no text of a stranger's choosing goes out under this domain.
 */
export async function sendBuildingSignupConfirmation(to: string) {
  return deliver("signup confirmation", [{
    to,
    subject: "TENANTNET.NYC — We received your request",
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Request Received
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          Thanks for your interest in bringing TENANTNET.NYC to your building.
        </p>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;line-height:1.6;">
          We've received your request and will review it shortly. If approved, we'll set up your building's private forum and send you login credentials.
        </p>
        <p style="margin:0;font-size:14px;color:#a8a29e;">
          Questions? Reply to this email.
        </p>
      `),
  }]);
}

/** A new post, to the admins who asked to have posts forwarded. One email for each address in `to`. */
export async function sendPostForwardEmail(
  to: string[],
  postTitle: string,
  sectionName: string,
  postUrl: string,
) {
  const subject = `[Auto-Forward] New post in ${sectionName}: ${postTitle}`;
  const html = wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:20px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Auto-Forwarded Post
        </h2>
        <p style="margin:0 0 16px;font-size:14px;color:#a8a29e;">
          A new post was created in <strong style="color:#d4795f;">${esc(sectionName)}</strong>
        </p>
        <div style="background:#2a2a2a;border:2px solid #3a3a3a;padding:16px;margin-bottom:24px;">
          <p style="margin:0;font-size:16px;font-weight:700;color:#f5f0eb;">${esc(postTitle)}</p>
        </div>
        <a href="${esc(postUrl)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:10px 20px;text-decoration:none;">
          View on TENANTNET.NYC
        </a>${manageNote("You receive this because auto-forward is enabled.", "/admin/notifications")}
      `);
  return deliver("post forward", to.map((address) => ({ to: address, subject, html })));
}

export async function sendWeeklyDigest(
  to: string,
  posts: { title: string; sectionName: string; createdAt: Date; url: string }[],
  buildingName: string,
) {
  const postRows = posts.map((p) => `
    <tr>
      <td style="padding:8px 0;font-size:13px;color:#f5f0eb;border-bottom:1px solid #3a3a3a;">
        <a href="${esc(p.url)}" style="color:#f5f0eb;font-weight:700;">${esc(p.title)}</a>
        <br><span style="font-size:11px;color:#a8a29e;">${esc(p.sectionName)} &middot; ${p.createdAt.toLocaleDateString()}</span>
      </td>
    </tr>
  `).join("");

  return deliver("weekly digest", [{
    to,
    subject: `Weekly Digest — ${buildingName} (${posts.length} posts)`,
    html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Weekly Digest
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          ${esc(buildingName)} — ${posts.length} new ${posts.length === 1 ? "post" : "posts"} this week
        </p>
        <table style="margin:0 0 24px;width:100%;" cellpadding="0" cellspacing="0">
          ${postRows || '<tr><td style="padding:8px 0;font-size:13px;color:#a8a29e;">No new posts this week.</td></tr>'}
        </table>
        <a href="${esc(`${getSiteUrl()}/dashboard`)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:10px 20px;text-decoration:none;">
          Go to Dashboard
        </a>${manageNote("You receive this because the weekly digest is on for your account.", "/admin/notifications")}
      `),
  }]);
}
