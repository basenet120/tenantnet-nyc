"use client";

import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LANG_CODES, SUPPORTED_LANGS, type LangCode } from "@/lib/languages";
import { useBrowserValue } from "@/lib/use-browser-value";
import { useI18n } from "./i18n-provider";

const LANGUAGES = LANG_CODES.map((code) => ({ code, native: SUPPORTED_LANGS[code].native }));

export function LanguagePicker({ currentLang }: { currentLang?: string }) {
  const { t } = useI18n();
  const [chosenLang, setChosenLang] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  // A page that does not pass the language leaves it to the cookie.
  const cookieLang = useBrowserValue(() => document.cookie.match(/tn_lang=([a-z]{2})/)?.[1] ?? null, null);
  const lang = chosenLang ?? currentLang ?? cookieLang ?? "en";

  async function switchLang(code: LangCode) {
    if (code === lang) return;
    setSwitching(true);
    try {
      await fetch("/api/set-language", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang: code }),
      });
      setChosenLang(code);
      document.documentElement.setAttribute("dir", SUPPORTED_LANGS[code].dir);
      document.documentElement.setAttribute("lang", code);
      window.location.reload();
    } catch {
      setSwitching(false);
    }
  }

  const current = LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={switching}
        className="flex shrink-0 items-center gap-1.5 px-2 py-1.5 text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
        <span className="sr-only">{t("a11y_language")}: <span lang={current.code}>{current.native}</span></span>
        <span className="text-xs font-display uppercase tracking-wider" aria-hidden="true">
          {switching ? "..." : current.code.toUpperCase()}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[160px]">
        {LANGUAGES.map((l) => (
          <DropdownMenuItem
            key={l.code}
            lang={l.code}
            onClick={() => switchLang(l.code)}
            className={`flex items-center justify-between gap-4 ${
              l.code === lang ? "text-terracotta" : "text-offwhite"
            }`}
          >
            <span>{l.native}</span>
            <span aria-hidden="true" className="text-[0.625rem] text-[var(--color-text-secondary)] uppercase">{l.code}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
