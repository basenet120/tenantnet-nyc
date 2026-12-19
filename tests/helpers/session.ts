import { createAdminSession, createUnitSession } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { requestCookies } from "./cookies";

/** Makes the requests that follow come from this unit, through a real session row. */
export async function signInAsUnit(unit: { id: string; buildingId: string }) {
  const token = await createUnitSession(unit.id, unit.buildingId);
  requestCookies.set(COOKIE_NAME, token);
  return token;
}

/**
 * Makes the requests that follow come from this admin. A system admin has no building of
 * its own: pass the one it has switched to, or leave it out for the system view.
 */
export async function signInAsAdmin(admin: { id: string; buildingId: string | null }, buildingId = admin.buildingId) {
  const token = await createAdminSession(admin.id, buildingId);
  requestCookies.set(COOKIE_NAME, token);
  return token;
}

/** Makes the requests that follow anonymous. Runs before every test. */
export function signOut() {
  requestCookies.clear();
}
