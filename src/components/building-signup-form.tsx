"use client";

import { useEffect, useRef, useState, FormEvent } from "react";

const BOROUGHS = [
  { value: "manhattan", label: "Manhattan" },
  { value: "bronx", label: "Bronx" },
  { value: "brooklyn", label: "Brooklyn" },
  { value: "queens", label: "Queens" },
  { value: "staten_island", label: "Staten Island" },
];

type Text = Record<
  | "address" | "borough" | "choose" | "zip" | "name" | "email" | "phone" | "units" | "message"
  | "submit" | "submitting" | "failed" | "doneTitle" | "doneText",
  string
>;

/** `text`: the form's words, from the landing page's strings, which only that page reads. */
export function BuildingSignupForm({ text }: { text: Text }) {
  const [address, setAddress] = useState("");
  const [borough, setBorough] = useState("");
  const [zip, setZip] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [unitCount, setUnitCount] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");

  // The form is replaced by what became of it, and the reader is taken there.
  const received = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (submitted) received.current?.focus();
  }, [submitted]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      const res = await fetch("/api/building-signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: address.trim(),
          borough: borough || undefined,
          zip: zip.trim() || undefined,
          contactName: contactName.trim(),
          contactEmail: contactEmail.trim(),
          contactPhone: contactPhone.trim() || undefined,
          unitCount: unitCount ? parseInt(unitCount) : undefined,
          message: message.trim() || undefined,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || text.failed);
        return;
      }

      setSubmitted(true);
    } catch {
      setError(text.failed);
    } finally {
      setSubmitting(false);
    }
  }

  if (submitted) {
    return (
      <div className="border-2 border-[var(--color-sage)] p-6 text-center">
        <h3 ref={received} tabIndex={-1} className="font-display uppercase text-[var(--color-sage-text)]" style={{ fontSize: "1.125rem" }}>{text.doneTitle}</h3>
        <p className="text-sm text-[var(--color-text-secondary)] mt-2">
          {text.doneText}
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="signup-address" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
          {text.address} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
        </label>
        <input
          id="signup-address"
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          required
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="signup-borough" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>{text.borough}</label>
          <select id="signup-borough" value={borough} onChange={(e) => setBorough(e.target.value)}>
            <option value="">{text.choose}</option>
            {BOROUGHS.map((b) => (
              <option key={b.value} value={b.value} lang="en">{b.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="signup-zip" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>{text.zip}</label>
          <input id="signup-zip" type="text" value={zip} onChange={(e) => setZip(e.target.value)} />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="signup-name" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
            {text.name} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
          </label>
          <input id="signup-name" type="text" autoComplete="name" value={contactName} onChange={(e) => setContactName(e.target.value)} required />
        </div>
        <div>
          <label htmlFor="signup-email" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>
            {text.email} <span aria-hidden="true" style={{ color: "var(--color-terracotta-text)" }}>*</span>
          </label>
          <input id="signup-email" type="email" autoComplete="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} required />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="signup-phone" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>{text.phone}</label>
          <input id="signup-phone" type="tel" autoComplete="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
        </div>
        <div>
          <label htmlFor="signup-units" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>{text.units}</label>
          <input id="signup-units" type="number" value={unitCount} onChange={(e) => setUnitCount(e.target.value)} min="1" />
        </div>
      </div>

      <div>
        <label htmlFor="signup-message" className="block text-xs uppercase tracking-wider mb-1 font-bold" style={{ color: "var(--color-text-secondary)" }}>{text.message}</label>
        <textarea id="signup-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} />
      </div>

      {error && (
        <p role="alert" className="border-2 border-[var(--color-danger)] px-4 py-3 text-sm text-[var(--color-danger-text)]">
          {error}
        </p>
      )}

      <button type="submit" disabled={submitting} className="btn btn-primary w-full disabled:opacity-50">
        {submitting ? text.submitting : text.submit}
      </button>
    </form>
  );
}
