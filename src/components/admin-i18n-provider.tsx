"use client";
import { createContext, useContext, useMemo } from "react";
import type { AdminStrings } from "@/lib/get-admin-strings";

type Translate = (key: keyof AdminStrings) => string;

const AdminI18nContext = createContext<{ t: Translate; lang: string }>({
  t: (key) => key,
  lang: "en",
});

export function AdminI18nProvider({ strings, lang, children }: { strings: AdminStrings; lang: string; children: React.ReactNode }) {
  // One `t` for as long as the strings stay the same: see I18nProvider.
  const value = useMemo(() => {
    const t: Translate = (key) => strings[key] ?? key;
    return { t, lang };
  }, [strings, lang]);

  return <AdminI18nContext.Provider value={value}>{children}</AdminI18nContext.Provider>;
}

export function useAdminI18n() {
  return useContext(AdminI18nContext);
}
