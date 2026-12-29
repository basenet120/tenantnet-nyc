import { redirect } from "next/navigation";
import { getSession, signedOutPath } from "@/lib/auth";
import { titled } from "@/lib/page-title";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = titled("settings_title");

// Nor can it send away a visitor with no session.
export default async function Layout({ children }: { children: React.ReactNode }) {
  if (!(await getSession())) redirect(await signedOutPath());
  return children;
}
