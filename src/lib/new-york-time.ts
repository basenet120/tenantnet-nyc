// A meeting is at a time on a wall in New York, whatever zone the server or the browser
// keeps. These two turn what an <input type="datetime-local"> holds into a moment and back.

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** `at` as the clock in New York shows it: "2026-12-30T19:00". */
export function newYorkLocal(at: Date): string {
  const part = Object.fromEntries(PARTS.formatToParts(at).map(({ type, value }) => [type, value]));
  return `${part.year.padStart(4, "0")}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
}

/** The moment at which the clock in New York shows `local`, or null if it is no such time. */
export function newYorkMoment(local: unknown): Date | null {
  if (typeof local !== "string" || !/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(local)) return null;
  const asUtc = Date.parse(`${local}:00Z`);
  // New York is four or five hours behind. A time the clock skips in March is neither.
  for (const hours of [4, 5]) {
    const at = new Date(asUtc + hours * 3_600_000);
    if (!Number.isNaN(at.getTime()) && newYorkLocal(at) === local) return at;
  }
  return null;
}

/** A calendar day as a request names one ("2026-12-30"), at midnight UTC, or null. */
export function calendarDay(day: unknown): Date | null {
  if (typeof day !== "string" || !/^20\d\d-\d\d-\d\d$/.test(day)) return null;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day) ? at : null;
}

/** A calendar day (midnight UTC, as calendarDay() gives it) in the reader's language. */
export const dayText = (day: Date, lang: string): string => new Intl.DateTimeFormat([lang, "en"], { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" }).format(day);

/** The day in New York on which something was written, in the reader's language: the date on a post. */
export const newYorkDay = (at: Date | string, lang: string): string => new Intl.DateTimeFormat([lang, "en"], { timeZone: "America/New_York", year: "numeric", month: "short", day: "numeric" }).format(new Date(at));

/** A moment as someone in New York reads it, whatever time zone the server keeps. */
export function newYorkTime(at: Date, lang: string): string {
  // English when Node has no dates for the language (Haitian Creole), wherever the server runs.
  return new Intl.DateTimeFormat([lang, "en"], {
    timeZone: "America/New_York",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}
