import { notFound, redirect } from "next/navigation";
import { getSession, sessionBuildingId, signedOutPath } from "./auth";
import { getAppStrings } from "./get-app-strings";
import { governanceOf } from "./governance";

/**
 * How every page under /governance starts: who is looking, and the governance of the
 * building they are in. Without one that this viewer is told of, the page does not exist.
 */
export async function openGovernancePage() {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());
  const governance = await governanceOf(session);
  if (!governance) {
    // A system admin who has entered no building: there is no governance of every building.
    if (session.type === "admin" && !sessionBuildingId(session)) redirect("/admin/system");
    notFound();
  }
  return { session, governance, ...(await getAppStrings()) };
}
