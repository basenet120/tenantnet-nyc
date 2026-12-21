import Link from "next/link";
import type { ReactNode } from "react";

/** The frame of a page under /governance: the title, where "back" leads, and the building's name. */
export function GovernanceFrame({ title, building, back, dir, children }: { title: string; building: string; back: { href: string; label: string }; dir: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex items-center gap-4">
          <Link href={back.href} className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors" aria-label={back.label}>
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 rtl:-scale-x-100" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <div className="flex-1 min-w-0">
            {/* The site's h1 is 40px whatever class it has, unless told so: on a phone "association" would break in two. */}
            <h1 className="font-display text-2xl! sm:text-[2.5rem]! uppercase tracking-tight text-offwhite break-words" dir="auto">
              {title}
            </h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5"><bdi>{building}</bdi></p>
          </div>
        </div>
      </header>
      <div className="container-narrow py-8 space-y-10">{children}</div>
    </div>
  );
}

/** Text somebody typed, as it was typed: in its own direction, with its own line breaks. */
export function WrittenText({ children }: { children: string }) {
  return (
    <p className="text-sm text-offwhite whitespace-pre-wrap break-words" dir="auto">
      {children}
    </p>
  );
}

/** A form that is folded away until it is wanted. `about`: what it changes, where a page has several with one label. */
export function Folded({ label, about, children }: { label: string; about?: string; children: ReactNode }) {
  return (
    <details>
      <summary className="btn btn-outline btn-sm" aria-label={about ? `${label}: ${about}` : undefined}>{label}</summary>
      <div className="card-dark mt-4">{children}</div>
    </details>
  );
}
