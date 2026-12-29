"use client";

import { useEffect } from "react";

const usable = (element: Element) => element.isConnected && element.getClientRects().length > 0;

/**
 * Keeps the keyboard's focus where it was when the control that had it is taken away: a row
 * that was deleted, a button that a form replaced, a control the page drew again somewhere
 * else, a button that is disabled while it saves. The browser drops the focus to the top of
 * the page then, and whoever uses a keyboard or a screen reader starts over.
 *
 * Mounted once, in the root layout. A control that is enabled again gets the focus back; one
 * that is gone leaves it to the nearest thing around it that is still there. A page that moves
 * the focus itself, and a dialog that gives it back, come first: this only looks when nothing
 * has the focus.
 */
export function FocusKeeper() {
  useEffect(() => {
    let held: HTMLElement | null = null;
    let around: HTMLElement[] = [];
    let timer = 0;

    const nothingFocused = () => document.activeElement === document.body || document.activeElement === null;

    function hold(event: FocusEvent) {
      const target = event.target as HTMLElement;
      if (!(target instanceof HTMLElement) || target === document.body) return;
      held = target;
      around = [];
      for (let up = target.parentElement; up && up !== document.body; up = up.parentElement) around.push(up);
    }

    // The person left the control themselves, by clicking on nothing: there is nothing to keep.
    function release(event: FocusEvent) {
      const left = event.target;
      setTimeout(() => {
        if (left === held && nothingFocused() && held && usable(held) && !held.matches(":disabled")) held = null;
      });
    }

    function restore() {
      if (!held || !nothingFocused()) return;
      if (usable(held)) {
        // Still disabled: the change that enables it brings us back here.
        if (!held.matches(":disabled")) held.focus({ preventScroll: true });
        return;
      }
      const place = around.find(usable);
      held = null;
      if (!place) return;
      // Focusable for this moment only, so that it does not become a stop of the Tab key.
      const added = !place.hasAttribute("tabindex");
      if (added) place.tabIndex = -1;
      place.focus({ preventScroll: true });
      if (added) place.addEventListener("blur", () => place.removeAttribute("tabindex"), { once: true });
    }

    const changes = new MutationObserver(() => {
      if (!held || !nothingFocused()) return;
      clearTimeout(timer);
      timer = window.setTimeout(restore, 80);
    });

    document.addEventListener("focusin", hold);
    document.addEventListener("focusout", release);
    changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    return () => {
      document.removeEventListener("focusin", hold);
      document.removeEventListener("focusout", release);
      changes.disconnect();
      clearTimeout(timer);
    };
  }, []);

  return null;
}
