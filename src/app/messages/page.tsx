import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Messages } from "@/components/messages";
import { getSession, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { mayMessage, messageTag } from "@/lib/messages";
import { titled } from "@/lib/page-title";
import { roleText } from "@/lib/role-wording";

/** Not titled for whoever is answered as if there were no such page: a 404 has the site's title. */
export async function generateMetadata(): Promise<Metadata> {
  const session = await getSession();
  return session && mayMessage(session) ? titled("messages_title")() : {};
}

/**
 * Private messages between two accounts of the building. The server knows only who is signed
 * in: everything else on this page is asked for, opened and drawn in the browser.
 * src/proxy.ts answers whoever takes no part before this does, and gives the page its policy.
 */
export default async function MessagesPage() {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());
  const tag = await messageTag(session);
  if (!tag) notFound();
  // What the account signs in with, for the password manager of whoever is asked for the password here.
  const username = session.type === "unit" ? (await prisma.unit.findUnique({ where: { id: session.unitId }, select: { username: true } }))?.username : session.email;

  const { t, dir } = await getAppStrings();
  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link href="/dashboard" className="-m-0.5 p-0.5 text-[var(--color-text-secondary)] hover:text-offwhite transition-colors" aria-label={t("nav_back_dashboard")}>
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 rtl:-scale-x-100" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <h1 className="min-w-0 flex-auto font-display text-2xl uppercase tracking-tight text-offwhite">{t("messages_title")}</h1>
          <span className="badge badge-terracotta">{session.type === "unit" ? `${t("common_unit")} ${session.unitLabel}` : roleText(session.role, t, session.side)}</span>
        </div>
      </header>

      <div className="container-narrow py-8">
        <Messages tag={tag} household={session.type === "unit"} username={username ?? ""} />
      </div>
    </div>
  );
}
