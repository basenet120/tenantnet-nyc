"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { leaveOnSignOut } from "@/lib/leave-on-sign-out";

/** Mounted once, in the root layout. `account`: whom the page was drawn for, accountTag() in auth.ts. */
export function LeaveOnSignOut({ account }: { account: string | null }) {
  const router = useRouter();
  useEffect(() => leaveOnSignOut(account, () => router.refresh()), [account, router]);
  return null;
}
