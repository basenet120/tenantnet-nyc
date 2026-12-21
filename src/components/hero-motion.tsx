"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useBrowserValue } from "@/lib/use-browser-value";

const HeroMotion = createContext({ still: false, toggle: () => {} });

export const useHeroMotion = () => useContext(HeroMotion);

/**
 * The landing page's sky, traffic and scroll hint move for as long as the page is open, so
 * whoever is distracted by it can stop it. It starts still for a visitor whose system asks
 * for less motion. Everything that moves in there asks `still`, or is stopped by the
 * attribute.
 */
export function HeroMotionArea({ className, children }: { className: string; children: ReactNode }) {
  const reduced = useBrowserValue(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, false);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const still = chosen ?? reduced;
  const value = useMemo(() => ({ still, toggle: () => setChosen(!still) }), [still]);

  return (
    <HeroMotion.Provider value={value}>
      <section className={className} data-still={still || undefined}>
        {children}
      </section>
    </HeroMotion.Provider>
  );
}

export function HeroMotionButton({ pause, play }: { pause: string; play: string }) {
  const { still, toggle } = useHeroMotion();
  return (
    <button
      type="button"
      onClick={toggle}
      className="absolute bottom-4 end-4 z-40 min-h-6 px-2 py-1 text-xs uppercase tracking-[0.1em] text-[var(--color-text-secondary)] hover:text-offwhite bg-[var(--color-charcoal)]"
    >
      {still ? play : pause}
    </button>
  );
}
