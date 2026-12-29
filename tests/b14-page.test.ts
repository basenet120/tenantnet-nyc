import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessagesConversation, MessagesList, MessagesOff, type Actions } from "@/components/messages-views";
import adminStrings from "@/i18n/admin/b14-messages.en.json";
import strings from "@/i18n/app/b14-messages.en.json";
import type { Conversation, Listed, View } from "@/lib/message-client";

// What the messages page has to say, and when: before messages are turned on, on the help line
// that stays, and whenever something is not as it was. The views are drawn from data, with no
// strings around them, so what is read here are the names of the strings. That the page can be
// used by everybody is tests/b13-accessibility.test.ts; that what it shows is true, the others.

const day = "2026-12-20";
const person = (overrides: Partial<Listed> = {}): Listed => ({ account: "5B", household: true, name: "5B", role: null, open: true, earlier: false, blocked: false, unread: 0, ...overrides });
const talk = (overrides: Partial<Conversation> = {}): Conversation => ({ person: person(), news: null, messages: [], held: 0, unreadable: 0, number: Array(12).fill("00000"), stands: { ours: ["a k"], theirs: ["b k"] }, compared: "no", ...overrides });
const view = (overrides: Partial<View> = {}): View => ({ browsers: [{ id: "one", name: "10001", day, here: true }], news: [], email: false, wrongClock: false, people: [person()], conversation: null, ...overrides });

const nothing = () => {};
const actions: Actions = { turnOn: nothing, enter: nothing, leave: nothing, again: nothing, send: async () => null, accept: nothing, acceptOwn: nothing, confirm: nothing, remove: nothing, deleteConversation: nothing, block: nothing, email: nothing };
const props = { arrived: false, busy: false, actions };

const draw = (element: ReactElement) => renderToStaticMarkup(element);
const off = (household = true) => draw(createElement(MessagesOff, { ...props, household, username: "unit_3a", refused: null }));
const list = (overrides?: Partial<View>, household = true) => draw(createElement(MessagesList, { ...props, household, view: view(overrides) }));
const conversation = (overrides?: Partial<Conversation>, rest?: Partial<View>, household = true) => {
  const one = talk(overrides);
  return draw(createElement(MessagesConversation, { ...props, household, person: one.person, view: view({ conversation: one, ...rest }) }));
};

/** The names of the strings in what was drawn, in order. */
const said = (html: string) => [...html.matchAll(/messages_\w+/g)].map(([key]) => key);
const known = (household: boolean) => Object.keys(strings).filter((key) => key.startsWith("messages_know_") && (household || key !== "messages_know_block"));

describe("what somebody should know", () => {
  it.each([["a household", true], ["a tenant rep", false]])("is said to %s before messages are turned on, all of it", (_, household) => {
    const [before] = off(household).split("<form");
    expect(said(before).filter((key) => key.startsWith("messages_know_")).sort()).toEqual(known(household).sort());
  });

  it.each([["a household", true], ["a tenant rep", false]])("stays at hand for %s, in the list and in a conversation", (_, household) => {
    for (const page of [list({}, household), conversation({}, {}, household)]) {
      const help = /<details>[^]*<\/details>/.exec(page)![0];
      expect(said(help).sort()).toEqual(known(household).sort());
    }
  });

  it("is that it is a web page, which can be changed, and that there is something better", () => {
    expect(strings.messages_know_web).toMatch(/web page.*could change the page.*protects you better/);
    expect(strings.messages_know_never).toMatch(/do not write it here/);
    expect(strings.messages_know_who).toMatch(/who wrote to whom, and when.*court/);
  });

  it("promises nothing that is not so, and names nothing to be compared with", () => {
    for (const text of [...Object.values(strings), ...Object.values(adminStrings)]) expect(text).not.toMatch(/end.to.end|encrypt|signal|whatsapp|\bsafe\b|safely|secure|secret|guarantee|always|impossible|anonym|private(?! (messages|window))/i);
  });
});

describe("the fields", () => {
  it("say beside the password whose it is, to a password manager and to nobody else", () => {
    const [form] = /<form[^]*<\/form>/.exec(off())!;
    const names = form.match(/<input[^>]*autocomplete="username"[^>]*>/gi);
    expect(names).toHaveLength(1);
    expect(names![0]).toMatch(/^<input(?=.* type="text")(?=.* value="unit_3a")(?=.* hidden="")/);
  });

  it("have letters of 16 pixels, or an iPhone enlarges the page for them and leaves it so", () => {
    const fields = [off(), conversation()].flatMap((page) => page.match(/<(?:input|textarea)[^>]*>/g)!).filter((field) => !field.includes("hidden"));
    expect(fields).toHaveLength(2);
    for (const field of fields) expect(field).toMatch(/ class="[^"]*\btext-base!/);
  });
});

describe("a conversation", () => {
  it("says that the numbers were not compared, that they were, or that a browser was added since", () => {
    for (const compared of ["no", "yes", "changed"] as const) {
      expect(said(conversation({ compared })).filter((key) => /^messages_compare_(no|yes|changed)$/.test(key))).toEqual([`messages_compare_${compared}`]);
    }
  });

  it("puts what is new before the messages, with one button that accepts it", () => {
    const browsers = [{ line: "b k", id: "b", name: "10002", day: null }];
    const news = said(conversation({ news: { browsers, before: null, another: false } }));
    expect(news).toEqual(expect.arrayContaining(["messages_news", "messages_news_about", "messages_news_accept"]));
    expect(news.indexOf("messages_news")).toBeLessThan(news.indexOf("messages_none"));
    expect(said(conversation({ news: { browsers: [], before: { name: "5C", role: null }, another: false } }))).toEqual(expect.arrayContaining(["messages_news_renamed", "messages_news_accept"]));
    expect(said(conversation()).filter((key) => key.startsWith("messages_news"))).toEqual([]);
  });

  it("says that it is another account under a known name, and not that browsers were added to that one", () => {
    const news = { browsers: [{ line: "b k", id: "b", name: "10002", day: null }], before: null, another: true };
    // The second time as the name of the button.
    expect(said(conversation({ news })).filter((key) => key.startsWith("messages_news"))).toEqual(["messages_news_another", "messages_news_accept", "messages_news_accept"]);
    expect(strings.messages_news_another).toMatch(/not the same account.*someone else.*cannot write/);
  });

  it("offers no number to compare while there is none, and none at all where nobody is on the other side", () => {
    expect(said(conversation()).filter((key) => key.startsWith("messages_compare"))).toEqual(["messages_compare_no", "messages_compare"]);
    // A browser of one's own is to be answered for first.
    expect(said(conversation({ number: [] })).filter((key) => key.startsWith("messages_compare"))).toEqual(["messages_compare_no"]);
    expect(strings.messages_own_news_about).toMatch(/cannot write or compare numbers/);
    expect(said(conversation({ number: [], stands: { ours: ["a k"], theirs: [] } })).filter((key) => key.startsWith("messages_compare"))).toEqual([]);
  });

  it("says in the list and here that the own account has another browser, and offers to remove it", () => {
    const news = [{ line: "c k", id: "c", name: "10003", day }];
    for (const page of [list({ news }), conversation({}, { news })]) expect(said(page)).toEqual(expect.arrayContaining(["messages_own_news", "messages_own_news_about", "messages_own_news_accept", "messages_own_news_refuse"]));
  });

  it("says how many messages it does not show, and why", () => {
    expect(said(conversation({ held: 2 }))).toContain("messages_held");
    expect(said(conversation({ unreadable: 1 }))).toContain("messages_unreadable");
    expect(said(conversation()).filter((key) => /held|unreadable/.test(key))).toEqual([]);
  });

  it.each([
    ["is closed", { open: false }, "messages_closed"],
    ["is with an earlier account of the unit", { open: false, earlier: true }, "messages_earlier"],
    ["is with somebody who is blocked", { blocked: true }, "messages_blocking"],
  ])("that %s says so, and has no form to write in", (_, overrides, words) => {
    const page = said(conversation({ person: person(overrides) }));
    expect(page).toContain(words);
    expect(page).not.toContain("messages_write");
    expect(said(conversation())).toContain("messages_write");
  });

  it("can be blocked by a household and not by a tenant rep", () => {
    expect([true, false].map((household) => said(conversation({}, {}, household)).includes("messages_block"))).toEqual([true, false]);
  });

  it("shows a text as text: no markup, no link, nothing that is fetched", () => {
    const text = `<img src="https://example.test/x"> https://example.test/ [a](https://example.test)`;
    const [log] = conversation({ messages: [{ id: "m", mine: false, at: 0, text }] }).split("<form");
    expect(log).toContain("&lt;img src=&quot;https://example.test/x&quot;&gt; https://example.test/ [a](https://example.test)");
    expect(log).not.toMatch(/<(img|a|iframe|link)\b/);
  });

  it("asks the browser to keep the text to itself: not translated, not spell-checked, not written to the disk", () => {
    const field = /<textarea[^>]*>/.exec(conversation())![0].toLowerCase();
    for (const asked of ['translate="no"', 'spellcheck="false"', 'writingsuggestions="false"', 'autocomplete="off"']) expect(field).toContain(asked);
    // Safari looks at the form alone.
    expect(/<form[^>]*>/.exec(conversation())![0].toLowerCase()).toContain('autocomplete="off"');
  });

  it("says that the clock is wrong, in the list as well", () => {
    for (const page of [list({ wrongClock: true }), conversation({}, { wrongClock: true })]) expect(said(page)).toContain("messages_wrong_clock");
  });
});
