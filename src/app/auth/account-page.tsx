import { LanguagePicker } from "@/components/language-picker";

/** The frame of the sign-in page, for the pages that go with it: forgot and reset password. */
export function AccountPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center px-5 sm:px-6 py-12">
      <div className="fixed top-4 left-4 z-50">
        <LanguagePicker />
      </div>
      <div className="w-full max-w-md">
        <div className="text-center mb-10">
          <h1
            className="font-display text-4xl sm:text-5xl uppercase tracking-tight leading-[0.95]"
            style={{ color: "var(--color-offwhite)" }}
          >
            Tenant
            <br />
            Net<span style={{ color: "var(--color-terracotta)" }}>.NYC</span>
          </h1>
          <div className="mt-4 h-[2px] w-16 mx-auto" style={{ backgroundColor: "var(--color-terracotta)" }} />
          <p className="mt-4 text-sm" style={{ color: "var(--color-text-secondary)" }}>
            {title}
          </p>
        </div>
        {children}
      </div>
    </div>
  );
}

export function AccountPageError({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-6 px-4 py-3 text-sm"
      style={{
        border: "2px solid var(--color-danger)",
        backgroundColor: "rgba(196, 64, 64, 0.1)",
        color: "var(--color-danger)",
      }}
    >
      {children}
    </div>
  );
}

/** The line under a form that leads somewhere else, as on the sign-in page. */
export function AccountPageFooter({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="mt-8 pt-6 text-center text-sm"
      style={{ borderTop: "1px solid var(--color-border)", color: "var(--color-text-secondary)" }}
    >
      {children}
    </div>
  );
}
