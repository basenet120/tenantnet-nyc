"use client";

import { useId } from "react";

/** One setting that is on or off, with what it does beside the switch. */
export function ToggleSwitch({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <div
      className="flex items-center justify-between p-4 border-2"
      style={{ borderColor: "var(--color-border)", backgroundColor: "var(--color-charcoal-light)" }}
    >
      <div>
        <p id={`${id}-label`} className="text-sm font-bold" style={{ color: "var(--color-offwhite)" }}>{label}</p>
        <p id={`${id}-text`} className="text-xs mt-0.5" style={{ color: "var(--color-text-secondary)" }}>{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-text`}
        onClick={() => onChange(!checked)}
        className="relative w-12 h-6 transition-colors shrink-0 ms-4"
        style={{
          backgroundColor: checked ? "var(--color-terracotta)" : "var(--color-charcoal-lighter)",
          border: "2px solid",
          borderColor: checked ? "var(--color-terracotta)" : "var(--color-control)",
        }}
      >
        <span
          className="block w-4 h-4 transition-all"
          style={{ backgroundColor: "var(--color-offwhite)", marginInlineStart: checked ? "22px" : "2px" }}
        />
      </button>
    </div>
  );
}
