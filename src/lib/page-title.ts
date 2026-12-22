import type { Metadata } from "next";
import { getAdminStrings, type AdminStrings } from "./get-admin-strings";
import { getAppStrings, type AppStrings } from "./get-app-strings";

// Every page has a title of its own, in the reader's language: it is the first thing a screen
// reader says after a link is followed, and what tells one browser tab from another. It names
// the kind of page and nothing a tenant wrote, because a browser keeps titles in its history.
//
//   export const generateMetadata = titled("reports_title");
//
// A page drawn in the browser cannot have one: it is given by a layout.tsx beside it.

export const titled = (key: keyof AppStrings) => async (): Promise<Metadata> => ({ title: (await getAppStrings()).t(key) });

export const adminTitled = (key: keyof AdminStrings) => async (): Promise<Metadata> => ({ title: (await getAdminStrings()).t(key) });
