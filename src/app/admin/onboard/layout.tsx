import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { adminTitled } from "@/lib/page-title";
import { can } from "@/lib/permissions";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = adminTitled("system_onboard_short");

// Nor can it send away whoever is not a system admin, which the other system pages do.
export default async function Layout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) redirect("/admin/login");
  return children;
}
