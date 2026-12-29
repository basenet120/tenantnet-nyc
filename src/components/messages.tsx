"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { Refused, messageClient, type Reason, type View } from "@/lib/message-client";
import { MESSAGES_API } from "@/lib/message-limits";
import { messageStore } from "@/lib/message-store";
import { onSignOutElsewhere } from "@/lib/translation-cache";
import { useI18n } from "./i18n-provider";
import { MessagesConversation, MessagesList, MessagesOff, Stale, refusal, type Actions } from "./messages-views";

// The messages page in the browser. What is locked, opened and believed is decided in
// src/lib/message-client.ts, and what is shown is drawn in ./messages-views.tsx. This is what
// is between them: what is open now, when the site is asked, and when all of it is let go.
//
// Messages that were opened are in the memory of this page. They are dropped as it is left,
// when somebody signs out in another tab, and when the site says that another account is
// signed in. Nothing of them is in the address, the title or the history of the browser.

/** How often a page that is in sight asks for what is new. */
const EVERY = 20_000;

/** One thing is asked after another: one that is never answered must not hold up the rest. */
const PATIENCE = 20_000;

/** Runs `then` once the page as it is now has been drawn. One that is out of sight is not drawn. */
function onceDrawn(then: () => void) {
  if (document.visibilityState === "visible") requestAnimationFrame(() => requestAnimationFrame(then));
  else then();
}

const ask = (body: string) => fetch(MESSAGES_API, { method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store", signal: AbortSignal.timeout(PATIENCE) });

/** `tag`: under which name this browser keeps the keys of the account that is signed in. */
export function Messages({ tag, household, username }: { tag: string; household: boolean; username: string }) {
  const { t } = useI18n();
  const [client] = useState(() => messageClient({ tag, store: messageStore, subtle: crypto.subtle, ask }));
  const [phase, setPhase] = useState<"starting" | "off" | "on">("starting");
  const [view, setView] = useState<View | null>(null);
  /** The account whose conversation is open. */
  const [open, setOpen] = useState<string | null>(null);
  /** The same for what takes time: a look reads it when its turn comes, and its reader may have gone elsewhere by then. */
  const place = useRef<{ account: string | null }>({ account: null });
  /** The view on the screen took the place of another one. */
  const [arrived, setArrived] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Why messages were not turned on, or are not any more, and why the page may be out of date. */
  const [refused, setRefused] = useState<Reason | null>(null);
  const [stale, setStale] = useState<Reason | null>(null);

  // Two looks at once could each write down what the other did not see.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    waiting.current++;
    const result = line.current.then(work).finally(() => waiting.current--);
    line.current = result.catch(() => {});
    return result;
  }

  function go(account: string | null) {
    place.current = { account };
    setOpen(account);
  }

  /** Lets go of everything that was opened. */
  function empty(next: typeof phase) {
    client.clear();
    setView(null);
    go(null);
    setPhase(next);
  }

  /**
   * The same, for good. A browser can have a picture of the conversation that was open before, one
   * step ahead in its history, and a new step throws away what is ahead. It can take one of what is
   * left behind as well, so the page is drawn empty first.
   */
  function end(next: "starting" | "off", then?: () => void) {
    const onList = place.current.account === null;
    flushSync(() => empty(next));
    onceDrawn(() => {
      if (onList) window.history.pushState(null, "");
      then?.();
    });
  }

  /** Nobody is signed in any more, or somebody else is: this page is not theirs to see. */
  function abandon() {
    end("starting", () => window.location.replace("/dashboard"));
  }

  /** Why something was refused, with what that means for the page as a whole. */
  function settle(error: unknown): Reason {
    const reason = error instanceof Refused ? error.reason : "failed";
    if (reason === "session") abandon();
    if (reason === "browser") {
      end("off");
      setRefused(reason);
    }
    return reason;
  }

  // The same thing is said once, however often it happens.
  const complain = (reason: Reason) => toast.error(refusal(reason, t), { id: reason });

  /** Asks what is new, in the conversation that is open by the time it is asked. */
  const refresh = () =>
    inTurn(async () => {
      const { account } = place.current;
      try {
        setView(await client.look(account ?? undefined));
        setStale(null);
      } catch (error) {
        const reason = settle(error);
        if (reason !== "account" || account === null) return setStale(reason);
        // Whoever the conversation was with has gone, and what they wrote with them.
        complain(reason);
        if (place.current.account === account) show(null);
      }
    });

  /** Does what was asked for, and then looks at what came of it. Gives the reason if it was refused. */
  async function act(work: () => Promise<void>, then: () => void = () => void refresh()): Promise<Reason | null> {
    setBusy(true);
    setRefused(null);
    try {
      await inTurn(work);
      then();
      return null;
    } catch (error) {
      const reason = settle(error);
      // What it was refused for may be news to this page.
      if (phase === "on" && reason !== "session" && reason !== "browser") void refresh();
      return reason;
    } finally {
      setBusy(false);
    }
  }

  /** The same for what is not a form: it is said in passing how it went. */
  async function press(work: () => Promise<void>, done?: string, then?: () => void) {
    const reason = await act(work, then);
    if (reason) complain(reason);
    else if (done) toast.success(done);
  }

  function show(account: string | null) {
    go(account);
    setArrived(true);
    void refresh();
  }

  const actions: Actions = {
    async turnOn(password, replace) {
      const reason = await act(
        () => client.turnOn(password, replace),
        () => {
          // Asks the browser not to throw the keys away when it needs room. It may ask its owner, or refuse.
          void navigator.storage?.persist?.().catch(() => {});
          toast.success(t("messages_turned_on"));
          setPhase("on");
          show(null);
        },
      );
      setRefused(reason);
    },
    enter(account) {
      // One more step in the history, the same address again: the back button of a phone leads
      // to the list. Which conversation it was is not written there.
      window.history.pushState(null, "");
      show(account);
    },
    leave: () => window.history.back(),
    again: () => void refresh(),
    async send(account, text) {
      const from = place.current;
      const reason = await act(() => client.send(account, text));
      // The form that would say so was left meanwhile, and the text went with it.
      if (reason && place.current !== from) complain(reason);
      return reason;
    },
    accept: (account, lines, called) => void press(() => client.accept(account, lines, called)),
    acceptOwn: (lines) => void press(() => client.acceptOwn(lines)),
    confirm: (conversation) => void press(() => client.confirm(conversation)),
    remove(browser) {
      const here = browser === "all" || view?.browsers.some(({ id, here }) => here && id === browser);
      if (!here) return void press(() => client.remove(browser), t("messages_browser_removed"));
      void press(
        () => client.remove(browser),
        t("messages_turned_off"),
        () => {
          end("off");
          setArrived(true);
        },
      );
    },
    deleteConversation: (account) => void press(() => client.deleteConversation(account), t("messages_deleted")),
    block: (account, on) => void press(() => client.block(account, on)),
    email: (on) => void press(() => client.email(on)),
  };

  const started = useEffectEvent((on: boolean) => {
    setPhase(on ? "on" : "off");
    if (on) void refresh();
  });
  const notStarted = useEffectEvent((error: unknown) => {
    setPhase("off");
    setRefused(settle(error));
  });
  const poll = useEffectEvent(() => {
    if (phase === "on" && waiting.current === 0 && document.visibilityState === "visible") void refresh();
  });
  const goBack = useEffectEvent(() => {
    if (open !== null) show(null);
  });
  // A browser can keep a page that was left as it was, for its back button.
  const drop = useEffectEvent(() => flushSync(() => empty("starting")));
  // It can keep a picture of the page too, of what was drawn last, and shows that while a finger
  // swipes back: after signing out as well. Should no other page come after all, this one looks
  // again when its turn comes.
  const blank = useEffectEvent(() => flushSync(() => empty(phase)));
  const signedOut = useEffectEvent(() => abandon());

  useEffect(() => {
    client.isOn().then(
      (on) => started(on),
      (error) => notStarted(error),
    );
    const timer = setInterval(() => poll(), EVERY);
    const looked = () => poll();
    const wentBack = () => goBack();
    const left = () => drop();
    const leaving = () => blank();
    const returned = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    // Every link here loads a whole page: this one's memory goes with it, and so does its
    // policy, which the rest of the site could not work under. Nothing but the browser is to
    // hear of the click.
    const followed = (event: MouseEvent) => {
      const link = event.target instanceof Element && event.target.closest("a");
      if (!link) return;
      event.stopPropagation();
      // The skip link leads to this same page. A step of its own in the history would be taken
      // for one out of a conversation.
      if (link.getAttribute("href") === "#content") {
        event.preventDefault();
        document.getElementById("content")?.focus();
        return;
      }
      // One that opens in another tab leaves this page open.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target) return;
      // An iPhone does not say `beforeunload`, and Safari draws nothing more of a page once the next
      // one is asked for. So this one is drawn empty first.
      event.preventDefault();
      leaving();
      onceDrawn(() => window.location.assign(link.href));
    };
    document.addEventListener("visibilitychange", looked);
    window.addEventListener("popstate", wentBack);
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("pagehide", left);
    window.addEventListener("pageshow", returned);
    window.addEventListener("click", followed, true);
    const stopListening = onSignOutElsewhere(() => signedOut());
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", looked);
      window.removeEventListener("popstate", wentBack);
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("pagehide", left);
      window.removeEventListener("pageshow", returned);
      window.removeEventListener("click", followed, true);
      stopListening();
    };
  }, [client]);

  if (phase === "off") return <MessagesOff household={household} username={username} arrived={arrived} busy={busy} refused={refused} actions={actions} />;
  const person = view?.people.find(({ account }) => account === open);
  return (
    <div className="space-y-6">
      {stale && <Stale reason={stale} actions={actions} />}
      {!view && !stale && (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          {t("loading")}
        </p>
      )}
      {view &&
        (person ? (
          <MessagesConversation key={person.account} person={person} view={view} household={household} arrived={arrived} busy={busy} actions={actions} />
        ) : (
          <MessagesList view={view} household={household} arrived={arrived} busy={busy} actions={actions} />
        ))}
    </div>
  );
}
