import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSession, sessionTokenHash } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { COOKIE_NAME } from "@/lib/constants";
import { removeBrowsersWith, secretsIn } from "@/lib/messages";
import { dropPictures } from "@/lib/page-pictures";

export async function POST(request?: Request) {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(COOKIE_NAME)?.value;

  // A browser that read messages, and is not to go on doing so, says which of the account's
  // browsers it was: from now on nothing is locked for it. Signing out goes on if this fails.
  const body = (await request?.json().catch(() => null)) as { messageSecrets?: unknown } | null | undefined;
  const secrets = secretsIn(body?.messageSecrets);
  if (secrets.length > 0) {
    try {
      const session = await getSession();
      if (session) await removeBrowsersWith(session.type === "unit" ? { unitId: session.unitId } : { adminId: session.adminId }, secrets);
    } catch {
      console.error("[messages] Could not remove a browser that signed out");
    }
  }

  if (sessionToken) {
    await prisma.session.deleteMany({ where: { tokenHash: sessionTokenHash(sessionToken) } });
  }

  cookieStore.delete(COOKIE_NAME);

  return NextResponse.json({ success: true }, { headers: dropPictures(request) });
}
