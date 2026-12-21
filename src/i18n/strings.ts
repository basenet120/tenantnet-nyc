// The interface strings, in English: the one place where the files are put together.
//
// The app's strings are app.en.json followed by one file per phase in app/, and the admin
// pages' strings are admin.en.json followed by one file per phase in admin/. A phase adds a
// string, or a kind of audit log entry, by editing its own file and nothing else: the
// objects below, their types and everything read from them follow.
//
// Everything that reads interface strings takes them from here, never from a JSON file:
// getAppStrings() and getAdminStrings(), the AppStrings and AdminStrings types,
// src/lib/audit-log.ts, and scripts/prewarm-translations.ts. A translation is stored under
// a hash of the whole object, so the script has to translate exactly the object the app
// serves, keys in the same order.
//
// A key belongs to one file. Spreading would let a later file silently replace an earlier
// one's string; tests/interface-strings.test.ts fails instead. The same test fails for a
// file that is in one of the folders and not listed here.
//
// Relative imports only: the prewarm script loads this file outside Next.js.
import admin from "./admin.en.json";
import adminB10 from "./admin/b10-vault.en.json";
import adminB11 from "./admin/b11-mutual-aid.en.json";
import adminB12 from "./admin/b12-public-pages.en.json";
import adminB13 from "./admin/b13-languages.en.json";
import adminB14 from "./admin/b14-messages.en.json";
import adminB2 from "./admin/b2-print.en.json";
import adminB3 from "./admin/b3-reports.en.json";
import adminB5 from "./admin/b5-visibility.en.json";
import adminB7 from "./admin/b7-roles.en.json";
import adminB8 from "./admin/b8-association.en.json";
import adminB9 from "./admin/b9-board.en.json";
import app from "./app.en.json";
import appB10 from "./app/b10-vault.en.json";
import appB11 from "./app/b11-mutual-aid.en.json";
import appB12 from "./app/b12-public-pages.en.json";
import appB13 from "./app/b13-languages.en.json";
import appB14 from "./app/b14-messages.en.json";
import appB2 from "./app/b2-print.en.json";
import appB3 from "./app/b3-reports.en.json";
import appB5 from "./app/b5-visibility.en.json";
import appB7 from "./app/b7-roles.en.json";
import appB8 from "./app/b8-association.en.json";
import appB9 from "./app/b9-board.en.json";

/** Sent to every visitor, signed in or not: nothing in it that only one role should read. */
export const appStrings = {
  ...app,
  ...appB2,
  ...appB3,
  ...appB5,
  ...appB7,
  ...appB8,
  ...appB9,
  ...appB10,
  ...appB11,
  ...appB12,
  ...appB13,
  ...appB14,
};

/** The admin pages' strings, sent to whoever opens a page under /admin. */
export const adminStrings = {
  ...admin,
  ...adminB2,
  ...adminB3,
  ...adminB5,
  ...adminB7,
  ...adminB8,
  ...adminB9,
  ...adminB10,
  ...adminB11,
  ...adminB12,
  ...adminB13,
  ...adminB14,
};
