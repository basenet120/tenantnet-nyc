"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AccountPageError } from "@/app/auth/account-page";
import type { Conversation, Listed, Reason, Stranger, View } from "@/lib/message-client";
import { MESSAGE_LIMITS } from "@/lib/message-limits";
import { calendarDay, dayText, newYorkTime } from "@/lib/new-york-time";
import { roleText } from "@/lib/role-wording";
import { useI18n } from "./i18n-provider";
import { ToggleSwitch } from "./toggle-switch";

// What the messages page shows: the form that turns messages on, the list, one conversation.
// Each is drawn from what it is given. ./messages.tsx holds that, and does what is asked.
//
// A message is shown as text, in the direction of its own letters. An address in it is not a
// link, and nothing is fetched for it. Browsers are asked not to translate it, not to check
// its spelling and not to propose how it goes on: some do these things by sending the text to
// the company that made them.

/** What a view can ask for. `account` is another account, `lines` are browsers as a View names them. */
export type Actions = {
  turnOn: (password: string, replace: boolean) => void;
  enter: (account: string) => void;
  leave: () => void;
  again: () => void;
  /** Why it was not sent, or null. */
  send: (account: string, text: string) => Promise<Reason | null>;
  accept: (account: string, lines: string[], called: { name: string | null; role: string | null }) => void;
  acceptOwn: (lines: string[]) => void;
  confirm: (conversation: Conversation) => void;
  remove: (browser: string | "all") => void;
  deleteConversation: (account: string) => void;
  block: (account: string, on: boolean) => void;
  email: (on: boolean) => void;
};

type Translate = ReturnType<typeof useI18n>["t"];

/** Asks the browser not to finish sentences. React's types do not know this attribute yet. */
const NO_SUGGESTIONS = { writingsuggestions: "false" };

const NOTICE = "space-y-3 border-2 border-amber bg-[var(--color-amber)]/10 px-4 py-3 text-sm text-offwhite";
const SMALL = "text-xs text-[var(--color-text-secondary)]";
/** Letters of 16 pixels: for smaller ones an iPhone enlarges the page when the field is entered, and leaves it so. */
const FIELD = "text-base!";

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key: string) => String(values[key] ?? all));

/** Why something was not done. */
export function refusal(reason: Reason, t: Translate): string {
  const max = { crowded: MESSAGE_LIMITS.browsers, long: MESSAGE_LIMITS.text, full: MESSAGE_LIMITS.waiting }[reason as string];
  return fill(t(`messages_refused_${reason}`), max === undefined ? {} : { max });
}

/** An account as the page calls it: a unit by its label, an admin by name and role. */
function nameOf({ household, name, role }: Pick<Listed, "household" | "name" | "role">, t: Translate): string {
  if (household) return `${t("common_unit")} ${name}`;
  if (role === null) return name || t("messages_person_former");
  return name ? `${name} (${roleText(role, t)})` : roleText(role, t);
}

const browserText = (name: string, t: Translate) => fill(t("messages_browser"), { number: name });
const browsersText = (browsers: Stranger[], t: Translate) => browsers.map(({ name }) => browserText(name, t)).join(", ");

/** The heading of a view. One that took the place of another takes the focus with it: what had it is gone. */
function ViewHeading({ arrived, children }: { arrived: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (arrived) heading.current?.focus();
  }, [arrived]);
  return (
    <h2 ref={heading} tabIndex={-1} className="font-display text-xl! uppercase tracking-tight text-offwhite">
      {children}
    </h2>
  );
}

/** What messages are and are not. Said before they are turned on, and kept at hand from then on. */
function WhatToKnow({ household }: { household: boolean }) {
  const { t } = useI18n();
  const facts = ["locked", "web", "never", "who", "copies", "key", "shared", "days", "nobody", ...(household ? (["block"] as const) : []), "listed", "language"] as const;
  return (
    <ul className="list-disc space-y-2 ps-5 text-sm text-offwhite">
      {facts.map((fact) => (
        <li key={fact}>{fill(t(`messages_know_${fact}`), { days: MESSAGE_LIMITS.days })}</li>
      ))}
    </ul>
  );
}

function Help({ household }: { household: boolean }) {
  const { t } = useI18n();
  return (
    <details>
      <summary className="btn btn-outline btn-sm">{t("messages_know_title")}</summary>
      <div className="mt-4">
        <WhatToKnow household={household} />
      </div>
    </details>
  );
}

/** The page could not ask the site for what is new. */
export function Stale({ reason, actions }: { reason: Reason; actions: Actions }) {
  const { t } = useI18n();
  return (
    <div className={NOTICE}>
      <p role="alert">
        {t("messages_stale")} {refusal(reason, t)}
      </p>
      <button type="button" onClick={actions.again} className="btn btn-outline btn-sm">
        {t("messages_again")}
      </button>
    </div>
  );
}

// ─── Turning messages on ─────────────────────────────────

export function MessagesOff({ household, username, arrived, busy, refused, actions }: { household: boolean; username: string; arrived: boolean; busy: boolean; refused: Reason | null; actions: Actions }) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [replace, setReplace] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    actions.turnOn(password, replace);
  }

  return (
    <div className="space-y-10">
      <section>
        <p className="text-sm text-offwhite">{t("messages_intro")}</p>
        <h2 className="section-label mt-6">{t("messages_know_title")}</h2>
        <WhatToKnow household={household} />
      </section>

      <section className="space-y-4">
        <ViewHeading arrived={arrived}>{t("messages_off_title")}</ViewHeading>
        <p className={SMALL}>{t("messages_off_before")}</p>
        <form onSubmit={submit} className="card-dark space-y-4">
          {refused && <AccountPageError>{refusal(refused, t)}</AccountPageError>}
          {/* Tells a password manager whose password this is. One that is not told asks, and what is typed in the meantime can end up in its answer. */}
          <input type="text" autoComplete="username" value={username} readOnly hidden />
          <div>
            <label htmlFor="messages-password">{t("messages_off_password")}</label>
            <input
              id="messages-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              aria-invalid={refused === "password"}
              className={FIELD}
            />
            <p className="mt-2 text-xs">
              <Link href="/auth/forgot-password" className="inline-block py-1.5 underline">
                {t("login_forgot_password")}
              </Link>
            </p>
          </div>
          {/* Offered once it is needed: an account can have messages on in five browsers. */}
          {(refused === "crowded" || replace) && (
            <label className="cursor-pointer">
              <span className="flex items-start gap-2 text-sm text-offwhite">
                <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} className="mt-1 accent-[var(--color-terracotta)]" />
                {t("messages_off_replace")}
              </span>
            </label>
          )}
          <p className={SMALL}>{t("messages_off_keep")}</p>
          <button type="submit" disabled={busy} className="btn btn-primary">
            {t("messages_turn_on")}
          </button>
        </form>
      </section>
    </div>
  );
}

// ─── The list ────────────────────────────────────────────

/** Browsers of the account that its owner has not said are its own: if somebody else added one, this is all there is to notice it by. */
function OwnNews({ news, busy, actions }: { news: Stranger[]; busy: boolean; actions: Actions }) {
  const { t } = useI18n();
  if (news.length === 0) return null;
  return (
    <div className={NOTICE}>
      <p role="alert">{fill(t("messages_own_news"), { browsers: browsersText(news, t) })}</p>
      <p>{t("messages_own_news_about")}</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => actions.acceptOwn(news.map(({ line }) => line))} className="btn btn-outline btn-sm">
          {t("messages_own_news_accept")}
        </button>
        {/* One that is gone already cannot be removed again. */}
        {news.map(
          ({ id, name, day }) =>
            day !== null && (
              <button key={id} type="button" disabled={busy} onClick={() => actions.remove(id)} className="btn btn-warning btn-sm">
                {fill(t("messages_own_news_refuse"), { browser: browserText(name, t) })}
              </button>
            ),
        )}
      </div>
    </div>
  );
}

function WrongClock() {
  const { t } = useI18n();
  return (
    <p role="alert" className={NOTICE}>
      {t("messages_wrong_clock")}
    </p>
  );
}

export function MessagesList({ view, household, arrived, busy, actions }: { view: View; household: boolean; arrived: boolean; busy: boolean; actions: Actions }) {
  const { t } = useI18n();
  return (
    <div className="space-y-10">
      <OwnNews news={view.news} busy={busy} actions={actions} />
      {view.wrongClock && <WrongClock />}

      <section className="space-y-4">
        <ViewHeading arrived={arrived}>{t("messages_people")}</ViewHeading>
        {view.people.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t("messages_people_none")}</p>}
        <ul className="space-y-2">
          {view.people.map((person) => (
            <li key={person.account}>
              <button type="button" onClick={() => actions.enter(person.account)} className="card-dark flex w-full cursor-pointer flex-wrap items-center gap-2 text-start">
                <span className="me-auto min-w-0 text-sm font-semibold text-offwhite wrap-anywhere">{nameOf(person, t)}</span>
                {person.unread > 0 && <span className="badge badge-terracotta">{fill(t("messages_person_new"), { count: person.unread })}</span>}
                {person.earlier && <span className="badge badge-muted">{t("messages_person_earlier")}</span>}
                {!person.open && !person.earlier && <span className="badge badge-muted">{t("messages_person_off")}</span>}
                {person.blocked && <span className="badge badge-muted">{t("messages_person_blocked")}</span>}
              </button>
            </li>
          ))}
        </ul>
        <Help household={household} />
      </section>

      <OwnBrowsers browsers={view.browsers} busy={busy} actions={actions} />
      <ToggleSwitch label={t("messages_email")} description={t("messages_email_about")} checked={view.email} onChange={actions.email} />
    </div>
  );
}

function OwnBrowsers({ browsers, busy, actions }: { browsers: View["browsers"]; busy: boolean; actions: Actions }) {
  const { t, lang } = useI18n();
  const own = browsers.find(({ here }) => here);
  const turnOff = (which: string | "all", question: string) => window.confirm(question) && actions.remove(which);
  const added = (day: string) => {
    const at = calendarDay(day);
    return at && fill(t("messages_browser_added"), { day: dayText(at, lang) });
  };

  return (
    <section>
      <h2 className="section-label">{t("messages_browsers")}</h2>
      <p className={`mb-4 ${SMALL}`}>{t("messages_browsers_about")}</p>
      <ul className="space-y-2">
        {browsers.map(({ id, name, day, here }) => (
          <li key={id} className="flex flex-wrap items-center gap-3 border-2 border-[var(--color-border)] bg-[var(--color-charcoal-light)] p-3">
            <span className="me-auto text-sm text-offwhite">
              {browserText(name, t)}
              <span className={`block ${SMALL}`}>{added(day)}</span>
            </span>
            {here ? (
              <span className="badge badge-sage">{t("messages_browser_here")}</span>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => turnOff(id, fill(t("messages_browser_remove_confirm"), { browser: browserText(name, t) }))}
                aria-label={`${t("messages_browser_remove")}: ${browserText(name, t)}`}
                className="btn btn-outline btn-sm"
              >
                {t("messages_browser_remove")}
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-3">
        {own && (
          <button type="button" disabled={busy} onClick={() => turnOff(own.id, t("messages_turn_off_confirm"))} className="btn btn-outline btn-sm">
            {t("messages_turn_off")}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => turnOff("all", t("messages_turn_off_all_confirm"))} className="btn btn-outline btn-sm">
          {t("messages_turn_off_all")}
        </button>
      </div>
    </section>
  );
}

// ─── One conversation ────────────────────────────────────

/** `view.conversation` may still be another one, or none: this one has been asked for. */
export function MessagesConversation({ person, view, household, arrived, busy, actions }: { person: Listed; view: View; household: boolean; arrived: boolean; busy: boolean; actions: Actions }) {
  const { t } = useI18n();
  const conversation = view.conversation?.person.account === person.account ? view.conversation : null;
  const name = nameOf(person, t);
  const writes = person.open && !person.earlier && !person.blocked;

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <button type="button" onClick={actions.leave} className="btn btn-outline btn-sm">
          {t("messages_back")}
        </button>
        <ViewHeading arrived={arrived}>{name}</ViewHeading>
      </div>

      <OwnNews news={view.news} busy={busy} actions={actions} />
      {conversation && <News conversation={conversation} name={name} busy={busy} actions={actions} />}
      {view.wrongClock && <WrongClock />}
      {person.earlier && <p className={NOTICE}>{t("messages_earlier")}</p>}
      {!person.open && !person.earlier && <p className={NOTICE}>{fill(t("messages_closed"), { name })}</p>}
      {person.blocked && <p className={NOTICE}>{fill(t("messages_blocking"), { name })}</p>}

      {conversation ? (
        <>
          <Compare conversation={conversation} name={name} busy={busy} actions={actions} />
          <Log conversation={conversation} name={name} />
        </>
      ) : (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          {t("loading")}
        </p>
      )}
      {writes && <WriteForm name={name} busy={busy} send={(text) => actions.send(person.account, text)} />}

      <Help household={household} />
      {/* A tenant rep cannot: a tenant would go on writing, and believe that it was read. */}
      {household && <ToggleSwitch label={fill(t("messages_block"), { name })} description={t("messages_block_about")} checked={person.blocked} onChange={(on) => actions.block(person.account, on)} />}
      <div>
        <button type="button" disabled={busy} onClick={() => window.confirm(fill(t("messages_delete_confirm"), { name })) && actions.deleteConversation(person.account)} className="btn btn-outline btn-sm">
          {t("messages_delete")}
        </button>
        <p className={`mt-2 ${SMALL}`}>{fill(t("messages_delete_about"), { name })}</p>
      </div>
    </div>
  );
}

/** What has changed on the other side since it was accepted: another browser, another name, or another account under the name. Nothing is written until this is answered. */
function News({ conversation: { person, news }, name, busy, actions }: { conversation: Conversation; name: string; busy: boolean; actions: Actions }) {
  const { t } = useI18n();
  if (!news) return null;
  const { browsers, before, another } = news;
  const added = !another && browsers.length > 0;
  return (
    <div className={NOTICE}>
      <div role="alert" className="space-y-3">
        {another && <p>{fill(t("messages_news_another"), { name })}</p>}
        {added && <p>{fill(t("messages_news"), { name, browsers: browsersText(browsers, t) })}</p>}
        {before && <p>{fill(t("messages_news_renamed"), { name, before: nameOf({ ...person, ...before }, t) })}</p>}
      </div>
      {added && <p>{t("messages_news_about")}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => actions.accept(person.account, browsers.map(({ line }) => line), { name: person.name, role: person.role })}
        aria-label={`${t("messages_news_accept")}: ${name}`}
        className="btn btn-warning btn-sm"
      >
        {t("messages_news_accept")}
      </button>
    </div>
  );
}

/**
 * Twelve groups of five digits: the same signs whatever language the page is in, from left to
 * right. A screen reader is given the digits one by one, and would else read out numbers.
 */
export function SafetyNumber({ groups }: { groups: string[] }) {
  return (
    <div dir="ltr">
      <p className="sr-only">{groups.map((group) => [...group].join(" ")).join(", ")}</p>
      <ol aria-hidden="true" className="grid w-fit grid-cols-3 gap-x-5 gap-y-1 font-mono text-lg text-offwhite sm:grid-cols-4">
        {groups.map((group, index) => (
          <li key={index}>{group}</li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Whether the two sides have compared their number, and the number. While it is open it stays
 * as it was opened, whatever the site says meanwhile: what is confirmed is what was read aloud.
 */
function Compare({ conversation, name, busy, actions }: { conversation: Conversation; name: string; busy: boolean; actions: Actions }) {
  const { t } = useI18n();
  const [shown, setShown] = useState<Conversation | null>(null);
  if (conversation.stands.theirs.length === 0) return null;
  // There is none while a browser of one's own is to be answered for, which is asked above.
  const isReady = conversation.number.length > 0;
  const moved = shown !== null && shown.number.join() !== conversation.number.join();

  return (
    <div className="space-y-4">
      <p role="status" className={SMALL}>
        {fill(t(`messages_compare_${conversation.compared}`), { name })}
      </p>
      {(isReady || shown) && (
        <button type="button" aria-expanded={shown !== null} onClick={() => setShown(shown ? null : conversation)} className="btn btn-outline btn-sm">
          {t("messages_compare")}
        </button>
      )}
      {shown && (
        <div className="card-dark space-y-4 text-sm">
          <p>{t("messages_compare_first")}</p>
          <p>{t("messages_compare_how")}</p>
          <SafetyNumber groups={shown.number} />
          <p>
            {t("messages_compare_why")} {t("messages_compare_differs")}
          </p>
          {moved ? (
            <>
              <p role="alert" className={NOTICE}>
                {t("messages_compare_moved")}
              </p>
              {isReady && (
                <button type="button" onClick={() => setShown(conversation)} className="btn btn-outline btn-sm">
                  {t("messages_compare_new")}
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                actions.confirm(shown);
                setShown(null);
              }}
              className="btn btn-primary btn-sm"
            >
              {t("messages_compare_same")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Log({ conversation: { messages, held, unreadable }, name }: { conversation: Conversation; name: string }) {
  const { t, lang } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const newest = messages.at(-1);
  // The newest message is in sight, unless the reader has gone back to an older one.
  useEffect(() => {
    if (box.current && (atEnd.current || newest?.mine)) box.current.scrollTop = box.current.scrollHeight;
  }, [newest?.id, newest?.mine]);

  function scrolled() {
    const { scrollHeight, scrollTop, clientHeight } = box.current!;
    atEnd.current = scrollHeight - scrollTop - clientHeight < 40;
  }

  return (
    <div>
      {/* Reached with the Tab key as well, because it scrolls. */}
      <div ref={box} role="log" aria-label={fill(t("messages_with"), { name })} tabIndex={0} onScroll={scrolled} className="max-h-[60dvh] overflow-y-auto border-2 border-[var(--color-border)] p-3">
        {messages.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t("messages_none")}</p>}
        <ul className="space-y-3">
          {messages.map(({ id, mine, at, text }) => (
            <li key={id} className={`w-fit max-w-[90%] border-2 px-3 py-2 ${mine ? "ms-auto border-[var(--color-terracotta-dark)]" : "border-[var(--color-border-light)]"}`}>
              <p className={SMALL}>
                <bdi>{mine ? t("messages_you") : name}</bdi>, <time dateTime={new Date(at).toISOString()}>{newYorkTime(new Date(at), lang)}</time>
              </p>
              {/* The language is not known: nobody was asked, and the site is not told. */}
              <p dir="auto" lang="" translate="no" className="mt-1 text-sm whitespace-pre-wrap text-offwhite wrap-anywhere">
                {text}
              </p>
            </li>
          ))}
        </ul>
      </div>
      {held > 0 && <p className={`mt-2 ${SMALL}`}>{fill(t("messages_held"), { count: held })}</p>}
      {unreadable > 0 && <p className={`mt-2 ${SMALL}`}>{fill(t("messages_unreadable"), { count: unreadable })}</p>}
    </div>
  );
}

function WriteForm({ name, busy, send }: { name: string; busy: boolean; send: (text: string) => Promise<Reason | null> }) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<Reason | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const written = text.trim();
    // Emptied, so that the browser says from now on that something has to be written.
    if (!written) return setText("");
    setSending(true);
    setRefused(null);
    const reason = await send(written);
    // What was not sent stays here, to be sent again or copied.
    if (!reason) setText("");
    setRefused(reason);
    setSending(false);
  }

  // To bring a tab back after a crash, browsers write to the disk what was typed and not sent,
  // unless autoComplete is off: Safari looks at the form, Firefox at the field, Chrome at both.
  return (
    <form onSubmit={submit} autoComplete="off" className="space-y-3">
      {refused && <AccountPageError>{refusal(refused, t)}</AccountPageError>}
      <div>
        <label htmlFor="message-text">{fill(t("messages_write"), { name })}</label>
        {/* No maxLength: a browser cuts a longer text that is pasted, and says nothing. */}
        <textarea
          id="message-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          required
          readOnly={sending}
          rows={3}
          dir="auto"
          translate="no"
          autoComplete="off"
          spellCheck={false}
          {...NO_SUGGESTIONS}
          aria-describedby="message-limit"
          aria-invalid={refused === "long"}
          className={FIELD}
        />
        <p id="message-limit" className={SMALL}>
          {fill(t("messages_write_limit"), { max: MESSAGE_LIMITS.text })}
        </p>
      </div>
      <button type="submit" disabled={busy} className="btn btn-primary">
        {sending ? t("messages_sending") : t("messages_send")}
      </button>
    </form>
  );
}
