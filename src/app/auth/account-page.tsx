import { LanguagePicker } from "@/components/language-picker";

const PLAIN = {
  color: "var(--color-text-secondary)",
  fontFamily: "var(--font-body)",
  fontSize: "0.875rem",
  letterSpacing: "normal",
  lineHeight: 1.6,
  textTransform: "none",
} as const;

/** The frame of the sign-in page and of the pages that go with it: forgot and reset password. */
export function AccountPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center px-5 sm:px-6 py-12">
      <div className="fixed top-4 left-4 z-50">
        <LanguagePicker />
      </div>
      <div className="w-full max-w-md">
        <div className="text-center mb-10">
          <p
            className="font-display text-[2.5rem] uppercase tracking-[-0.02em] leading-none"
            style={{ color: "var(--color-offwhite)" }}
          >
            Tenant
            <br />
            Net<span style={{ color: "var(--color-terracotta-text)" }}>.NYC</span>
          </p>
          <div className="mt-4 h-[2px] w-16 mx-auto" style={{ backgroundColor: "var(--color-terracotta)" }} />
          {/* The page's heading, small under the name of the site: a stylesheet rule for h1
              would make it large, so it says its own size. */}
          <h1 className="mt-4" style={PLAIN}>
            {title}
          </h1>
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
        color: "var(--color-danger-text)",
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
