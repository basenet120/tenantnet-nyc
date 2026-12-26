import { redirect } from "next/navigation";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { adminTitled } from "@/lib/page-title";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = adminTitled("building_moderation");

// Nor can it send away a visitor it has nothing for, which /admin does for itself: whoever is
// not signed in as an admin, and a system admin who has entered no building.
export default async function Layout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session || session.type !== "admin") redirect("/admin/login");
  if (!sessionBuildingId(session)) redirect("/admin/system");
  return children;
}
