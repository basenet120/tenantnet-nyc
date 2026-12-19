"use client";

import { useSyncExternalStore } from "react";

// Nothing announces a change to a cookie, to localStorage in the same tab or to an attribute
// in the DOM, so there is nothing to subscribe to: `read` runs again on every render.
const subscribeToNothing = () => () => {};

/**
 * A value only the browser has: a cookie, localStorage, an attribute in the DOM. Gives
 * `onServer` on the server and while the page hydrates, so both build the same HTML, and
 * what `read` returns from then on. This is what a `useEffect` that copies the value into
 * state does, without the extra state.
 */
export function useBrowserValue<T extends string | number | boolean | null>(read: () => T, onServer: T): T {
  return useSyncExternalStore(subscribeToNothing, read, () => onServer);
}
