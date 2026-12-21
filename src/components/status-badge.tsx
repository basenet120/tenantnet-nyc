import type { AppStrings } from "@/lib/get-app-strings";

const STATUS_STYLES: Record<string, string> = {
  reported:
    "bg-amber text-charcoal",
  acknowledged:
    "bg-terracotta-fill text-offwhite",
  fixed:
    "bg-sage-fill text-offwhite",
  unresolved:
    "bg-danger text-offwhite",
};

const FALLBACK = "bg-charcoal-lighter text-offwhite-dim";

/** The status of a post, worded by the string "audit_value_<status>". */
export function StatusBadge({ status, t }: { status: string; t: (key: keyof AppStrings) => string }) {
  const style = STATUS_STYLES[status] || FALLBACK;

  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wide rounded-[2px] leading-tight ${style}`}
    >
      {STATUS_STYLES[status] ? t(`audit_value_${status}` as keyof AppStrings) : status}
    </span>
  );
}
