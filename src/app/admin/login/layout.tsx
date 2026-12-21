import { adminTitled } from "@/lib/page-title";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = adminTitled("manager_login_title");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
