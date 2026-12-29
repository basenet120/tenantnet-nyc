import { onOtherAccountElsewhere, onSignOutElsewhere, tellAccount, tellNobody } from "./translation-cache";

// What an open tab does once nobody is signed in any more, or somebody else is. Tenants share
// computers: a page that was open must not stay readable, nor come back with the back button.

/** The pages that are for anyone. Every other one, and one added later, is left. */
export function isPublicPage(pathname: string): boolean {
  return ["/", "/login", "/admin/login"].includes(pathname) || pathname.startsWith("/auth/") || pathname.startsWith("/building/");
}

// The page of private messages has rules of its own for being left, and says so in what it
// draws. Its address is not asked: for whoever has no such page, that is one that leads nowhere,
// and a tab there does what a tab at any made-up address does.
const leavesByItself = () => document.querySelector("[data-leaves-by-itself]") !== null;

/**
 * Hides the page and has the site send the tab on: to the start page, to the admins' sign-in, or
 * to what whoever is signed in now may see. A whole page load, so that nothing the tab kept in
 * its memory for the back button is left.
 */
export function leave(): void {
  document.body.hidden = true;
  window.location.replace(window.location.pathname.startsWith("/admin") ? "/admin" : "/dashboard");
}

/**
 * Leaves the page when somebody signs out in another tab or signs in there to another account
 * than `account`, the one this tab was drawn for. `refresh` has the router draw the page again,
 * and forget the pages before it. Returns what stops it.
 */
export function leaveOnSignOut(account: string | null, refresh: () => void): () => void {
  const over = () => {
    if (leavesByItself()) return;
    if (isPublicPage(window.location.pathname)) refresh();
    else leave();
  };
  // A browser can keep a page that was left as it was, for its back button. It hears of nothing
  // meanwhile, so it is kept hidden, and asked for again when it comes back.
  const left = () => {
    if (!leavesByItself() && !isPublicPage(window.location.pathname)) document.body.hidden = true;
  };
  const returned = (event: PageTransitionEvent) => {
    if (!event.persisted || leavesByItself()) return;
    if (isPublicPage(window.location.pathname)) refresh();
    else window.location.reload();
  };

  window.addEventListener("pagehide", left);
  window.addEventListener("pageshow", returned);
  let stopListening: (() => void)[] = [];
  try {
    // A page drawn for nobody says so: a tab that did not hear of the sign-out, because it was
    // still loading, or whose session ended some other way, leaves once the next page is loaded
    // in this browser. Said before this tab listens, so that it does not hear itself.
    if (!account) tellNobody();
    stopListening = [onSignOutElsewhere(over), ...(account ? [onOtherAccountElsewhere(account, over)] : [])];
    if (account) tellAccount(account);
  } catch {
    // A browser in which tabs cannot tell each other anything: the two listeners above still stand.
  }
  return () => {
    window.removeEventListener("pagehide", left);
    window.removeEventListener("pageshow", returned);
    for (const stop of stopListening) stop();
  };
}
