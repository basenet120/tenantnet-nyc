import { adminTitled } from "@/lib/page-title";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = adminTitled("system_onboard_short");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
