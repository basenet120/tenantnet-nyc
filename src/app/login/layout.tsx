import { titled } from "@/lib/page-title";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = titled("login_sign_in");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
