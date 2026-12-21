import { accessOf, builtInRole, viewerFor, type Access, type AdminViewer, type BuiltInRole } from "@/lib/permissions";

// Viewers built by hand, for the tests that ask a rule directly instead of signing in.
//
// Before phase B7 an admin viewer was `{ type: "admin", role: "tenant_rep", buildingId }`.
// A rule no longer reads a role's name: it reads which side of the building the role is on
// and what the role holds. These make that viewer for one of the three built-in roles, so
// a test says the same thing it said before in the words the rules now take.

/** An admin with a built-in role, in `buildingId` (null: in no building), as the rules read one. */
export const adminViewer = (role: BuiltInRole, buildingId: string | null): AdminViewer => viewerFor(builtInRole(role), buildingId);

/** What the navigation and the footer are told about a unit, or an admin with a built-in role. */
export const accessFor = (who: "unit" | BuiltInRole): Access => (who === "unit" ? { type: "unit" } : accessOf(adminViewer(who, null)));
