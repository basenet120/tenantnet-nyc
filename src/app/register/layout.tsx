import { titled } from "@/lib/page-title";

// The page is drawn in the browser and cannot give its own title.
export const generateMetadata = titled("register_create_title");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
