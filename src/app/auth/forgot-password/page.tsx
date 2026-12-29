import { ForgotPasswordForm } from "./forgot-password-form";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("forgot_title");

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  // The admin sign-in page links here with ?from=admin, and gets its visitor back.
  const { from } = await searchParams;

  return <ForgotPasswordForm signInHref={from === "admin" ? "/admin/login" : "/login"} />;
}
