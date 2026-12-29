import type { Metadata } from "next";
import { getSession, type SessionData } from "./auth";
import { getAdminStrings, type AdminStrings } from "./get-admin-strings";
import { getAppStrings, type AppStrings } from "./get-app-strings";

// Every page has a title of its own, in the reader's language: it is the first thing a screen
// reader says after a link is followed, and what tells one browser tab from another. It names
// the kind of page and nothing a tenant wrote, because a browser keeps titles in its history.
//
//   export const generateMetadata = titled("reports_title", canSeeReports);
//   export const generateMetadata = titled("breadcrumb_report", (session, { id }) => readReport(session, id));
//
// A page that can answer 404 passes what it asks before it does. Next.js works out the title
// apart from the page and puts it in the tab over the 404 too: a title that did not ask would
// tell whoever is refused which page this is. They get the title of no page at all.
//
// A page drawn in the browser cannot have one: it is given by a layout.tsx beside it.

type Parts = Record<string, string>;
type Query = Record<string, string | string[] | undefined>;
type Address = { params?: Promise<Parts>; searchParams?: Promise<Query> };

/** What a page asks about its visitor and the parts of its address (`[id]`) before it shows itself. Null, false or 0: a 404. */
type Rule = (session: NonNullable<SessionData>, parts: Parts, query: Query) => unknown;

/** Whether the page at this address answers its visitor with a 404, by the rule it asks. */
export async function refuses(rule: Rule, { params, searchParams }: Address): Promise<boolean> {
  const session = await getSession();
  if (!session) return true;
  // Next.js gives a page the parts of its address encoded, and generateMetadata the same parts
  // decoded. The title asks about what the page looks up.
  const parts = Object.entries((await params) ?? {}).map(([name, part]) => [name, encodeURIComponent(part)]);
  return !(await rule(session, Object.fromEntries(parts), (await searchParams) ?? {}));
}

export const titled =
  (key: keyof AppStrings, rule?: Rule) =>
  async (address: Address = {}): Promise<Metadata> => {
    const shown = rule && (await refuses(rule, address)) ? "not_found_title" : key;
    return { title: (await getAppStrings()).t(shown) };
  };

export const adminTitled =
  (key: keyof AdminStrings, rule?: Rule) =>
  async (address: Address = {}): Promise<Metadata> =>
    rule && (await refuses(rule, address)) ? titled("not_found_title")() : { title: (await getAdminStrings()).t(key) };
