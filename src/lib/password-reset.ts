import { createHash, randomBytes } from "crypto";
import { prisma } from "./db";
import { FROM_ADDRESS, escapeHtml, resend, wrapHtml } from "./email";
import { removeOtherBrowsers } from "./messages";
import { hashPassword } from "./passwords";
import { getSiteUrl } from "./site-url";

/**
 * How long a reset link works. The email below and the interface strings (forgot_sent_desc
 * and reset_invalid_link in src/i18n/app.en.json) say "1 hour": change them together.
 */
export const PASSWORD_RESET_MINUTES = 60;

type Account = { unitId: string } | { adminId: string };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Makes a reset token for one account and returns it. The database keeps only its hash, so
 * this return value is the one copy there is: it goes into the emailed link and nowhere
 * else. Never log it.
 */
export async function createPasswordResetToken(account: Account): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await prisma.passwordResetToken.create({
    data: {
      ...account,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + PASSWORD_RESET_MINUTES * 60_000),
    },
  });
  return token;
}

/**
 * The link for a token. The token rides in the fragment, which a browser keeps to itself:
 * it is not in the request for the page, so it reaches no access log and no Referer header.
 */
export const passwordResetLink = (token: string) => `${getSiteUrl()}/auth/reset-password#token=${token}`;

/**
 * Emails `email` (already normalized) a link for each account that signs in with it: a
 * registered unit, an admin, or both. It tells its caller nothing, and the forgot-password
 * route calls it only after answering, so neither the answer nor its timing says whether
 * the address has an account.
 */
export async function sendPasswordResetLinks(email: string): Promise<void> {
  // With no email service a link has nowhere to go, and a token nobody receives is only a risk.
  if (!resend) {
    console.warn("[password-reset] RESEND_API_KEY not set — skipping password reset email");
    return;
  }

  try {
    await prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });

    const [unit, admin] = await Promise.all([
      prisma.unit.findUnique({ where: { email }, select: { id: true, isRegistered: true, passwordHash: true } }),
      prisma.admin.findUnique({ where: { email }, select: { id: true } }),
    ]);

    const links: { unit?: string; admin?: string } = {};
    if (unit?.isRegistered && unit.passwordHash) {
      links.unit = passwordResetLink(await createPasswordResetToken({ unitId: unit.id }));
    }
    if (admin) {
      links.admin = passwordResetLink(await createPasswordResetToken({ adminId: admin.id }));
    }
    if (!links.unit && !links.admin) return;

    const both = Boolean(links.unit && links.admin);
    const button = (link: string, label: string) => `
        <p style="margin:0 0 16px;">
          <a href="${escapeHtml(link)}" style="display:inline-block;background:#c45d3e;color:#f5f0eb;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;padding:12px 24px;text-decoration:none;">
            ${label}
          </a>
        </p>`;

    // The address was never verified, so this may reach a stranger: it names no unit and no person.
    const { error } = await resend.emails.send({
      from: FROM_ADDRESS,
      to: email,
      subject: "Reset your TENANTNET.NYC password",
      html: wrapHtml(`
        <h2 style="margin:0 0 8px;font-size:24px;font-weight:900;text-transform:uppercase;color:#c45d3e;font-family:'Archivo Black',Impact,sans-serif;">
          Reset Your Password
        </h2>
        <p style="margin:0 0 20px;font-size:15px;color:#f5f0eb;">
          Someone asked to reset the password of the TENANTNET.NYC account that signs in with this email address. If that was you, choose a new password here:
        </p>
        ${both ? `<p style="margin:0 0 20px;font-size:14px;color:#a8a29e;">This address signs in to a tenant account and to an admin account. Each button resets one of them.</p>` : ""}
        ${links.unit ? button(links.unit, both ? "Reset Tenant Password" : "Reset Password") : ""}
        ${links.admin ? button(links.admin, both ? "Reset Admin Password" : "Reset Password") : ""}
        <p style="margin:0;font-size:14px;color:#a8a29e;line-height:1.6;">
          The link works once and expires in 1 hour. If you did not ask for it, ignore this email: your password stays as it is.
        </p>
      `),
    });
    if (error) logFailure(error);
  } catch (error) {
    logFailure(error);
  }
}

// Only the kind of failure is logged. An error from the email service or the network can
// carry the message it was given, and that message holds the link.
function logFailure(error: unknown) {
  const kind = error !== null && typeof error === "object" && "name" in error ? String(error.name) : "unknown error";
  console.error("[password-reset] Failed to send password reset email:", kind);
}

/**
 * Sets a new password with a reset token. Returns the kind of account it belonged to, or
 * null if the token is wrong, expired or already used: the caller is told no more than that.
 *
 * A reset also ends every session of the account and every other link sent for it, and
 * removes every browser that reads the account's messages. Whoever knew the old password, or
 * had a device signed in, has to sign in again.
 */
export async function resetPassword(token: string, newPassword: string): Promise<"unit" | "admin" | null> {
  const tokenHash = hashToken(token);

  // Hashing a password is slow on purpose, so it is not done for a link that is no good.
  const link = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
  if (!link || link.expiresAt <= new Date()) return null;
  const passwordHash = await hashPassword(newPassword);

  return prisma.$transaction(async (tx) => {
    // Deleting the row is what makes a link work once. Of two requests that arrive together,
    // the second waits here for the first to finish and then finds nothing left to delete.
    const { count } = await tx.passwordResetToken.deleteMany({ where: { tokenHash, expiresAt: { gt: new Date() } } });
    if (count === 0) return null;

    if (link.unitId) {
      const changed = await tx.unit.updateMany({ where: { id: link.unitId, isRegistered: true }, data: { passwordHash } });
      if (changed.count === 0) return null;
      await tx.passwordResetToken.deleteMany({ where: { unitId: link.unitId } });
      await tx.session.deleteMany({ where: { unitId: link.unitId } });
      await removeOtherBrowsers(tx, { unitId: link.unitId });
      return "unit";
    }
    if (link.adminId) {
      await tx.admin.update({ where: { id: link.adminId }, data: { passwordHash } });
      await tx.passwordResetToken.deleteMany({ where: { adminId: link.adminId } });
      await tx.session.deleteMany({ where: { adminId: link.adminId } });
      await removeOtherBrowsers(tx, { adminId: link.adminId });
      return "admin";
    }
    return null;
  });
}
