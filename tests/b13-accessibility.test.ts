import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createElement, Fragment, type ComponentProps, type ReactNode } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessagesConversation, MessagesList, MessagesOff, SafetyNumber, Stale, type Actions } from "@/components/messages-views";
import { prisma } from "@/lib/db";
import { LANG_COOKIE } from "@/lib/languages";
import type { Conversation, Listed, Stranger, View } from "@/lib/message-client";
import { requestCookies } from "./helpers/cookies";
import { resetDatabase } from "./helpers/database";
import { createAdmin, createAdminWithRole, createBuilding, createComment, createPost, createRole, createSection, createUnit } from "./helpers/factories";
import { createCommittee, createDraft, createFigure, createMeeting, createOpenMotion, createWeight, setMode } from "./helpers/governance";
import { createLocalResource, createSkillListing } from "./helpers/mutual-aid";
import { createReport } from "./helpers/reports";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";
import { createVaultDocument } from "./helpers/vault";

// The accessibility rules that are easy to break without seeing it. The first half reads the
// source: no page has to be drawn to find a colour that is too dark or a name typed in
// English. The second draws pages, inside the layouts Next.js puts around them, and reads the
// HTML as a screen reader would: names, labels, headings, languages.
//
// What needs a browser (focus, the size of a page on a phone, contrast over a picture) is not
// here. "Accessibility" in CLAUDE.md says how to look at that.

const { at } = vi.hoisted(() => ({ at: { pathname: "/" } }));

vi.mock("next/font/google", () => ({ DM_Sans: () => ({ variable: "" }), Archivo_Black: () => ({ variable: "" }) }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => at.pathname,
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  // Everything but what only Next.js reads.
  default: (props: ComponentProps<"a"> & { prefetch?: boolean }) => createElement("a", { ...props, prefetch: undefined } as ComponentProps<"a">),
}));

// ─── The source ──────────────────────────────────────────

const css = readFileSync("src/app/globals.css", "utf8");
const components = globSync("src/**/*.tsx").map((path) => ({ path, text: readFileSync(path, "utf8") }));

/** A colour of globals.css as [red, green, blue], through whatever it refers to. */
function colour(name: string): number[] {
  const value = new RegExp(`--color-${name}: ([^;]+);`).exec(css)?.[1];
  if (!value) throw new Error(`globals.css has no --color-${name}`);
  const other = /^var\(--color-([a-z-]+)\)$/.exec(value);
  if (other) return colour(other[1]);
  const hex = value.slice(1);
  const long = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  return [0, 2, 4].map((start) => parseInt(long.slice(start, start + 2), 16));
}

/** The contrast ratio of WCAG 2.2, from its own definition. */
function contrast(one: string, two: string): number {
  const [light, dark] = [one, two]
    .map((name) => {
      const [red, green, blue] = colour(name).map((channel) => {
        const part = channel / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    })
    .sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const DARK = ["charcoal", "charcoal-light"];

/** What is written on what: 1.4.3 asks 4.5 of text, 1.4.11 asks 3 of the edge of a control. */
const PAIRS: [text: string, on: string[], atLeast: number][] = [
  ["offwhite", [...DARK, "charcoal-lighter", "terracotta-fill", "terracotta-dark", "terracotta-deep", "sage-fill", "sage-deep", "danger"], 4.5],
  ["text-secondary", [...DARK, "charcoal-lighter"], 4.5],
  ["muted", DARK, 4.5],
  ["terracotta-text", DARK, 4.5],
  ["terracotta-light", DARK, 4.5],
  ["sage-text", DARK, 4.5],
  ["danger-text", DARK, 4.5],
  ["amber", DARK, 4.5],
  ["charcoal", ["offwhite", "amber"], 4.5],
  ["terracotta-dark", ["offwhite"], 4.5],
  ["amber-ink", ["offwhite"], 4.5],
  // Large headings, and the ring around whatever has the focus.
  ["terracotta", [...DARK, "offwhite"], 3],
  ["control", DARK, 3],
];

describe("the colours of globals.css", () => {
  it.each(PAIRS.flatMap(([text, on, atLeast]) => on.map((ground) => ({ text, ground, atLeast }))))(
    "$text on $ground is at least $atLeast to 1",
    ({ text, ground, atLeast }) => {
      expect(contrast(text, ground)).toBeGreaterThanOrEqual(atLeast);
    },
  );

  it("are measured as WCAG measures them", () => {
    // Worked out by hand: #1a1a1a has a luminance of 0.0103, #ffffff has 1.
    expect(contrast("charcoal", "offwhite")).toBeCloseTo(15.4, 1);
  });
});

describe("globals.css", () => {
  it("shows where the focus is, and keeps it clear of the bar at the bottom", () => {
    expect(css).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--color-terracotta\)/);
    expect(css).toMatch(/scroll-padding-bottom: 5\.5rem/);
  });

  it("stops what moves for whoever asked for less motion", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it("does not space out the letters of scripts whose letters join", () => {
    expect(css).toMatch(/:root :is\(:lang\(ar\), :lang\(bn\), :lang\(yi\)\) \{\s*letter-spacing: normal/);
  });
});

describe("the components", () => {
  /** Text a reader is given and does not see on the page, typed into the code. */
  const typedIn = (text: string) =>
    [...text.matchAll(/\b(aria-label|aria-description|aria-roledescription|aria-valuetext|alt|title|placeholder)=(?:"([^"]*)"|\{\s*(["'`])([^"'`$]*)[^}]*\})/g)]
      .filter(([, , plain, , quoted]) => /[A-Za-z]{2}/.test(plain ?? quoted))
      .map(([all]) => all)
      // An example of an address is the same in every language.
      .filter((all) => all !== 'placeholder="https://"');

  it("have no name, hint or description in English only", () => {
    // The pictures a shared link is shown with are drawn on the server, in English.
    const found = components.filter(({ path }) => !/(opengraph|twitter)-image/.test(path)).flatMap(({ path, text }) => typedIn(text).map((name) => `${path}: ${name}`));

    expect(found).toEqual([]);
  });

  it("are read for them in every way one can be written", () => {
    for (const written of ['aria-label="Close"', "aria-label={'Close'}", "alt={`Photo ${n}`}", 'title="Close"']) expect(typedIn(written)).toHaveLength(1);
    for (const translated of ['aria-label={t("close")}', 'alt=""', "aria-label={`${t(\"edit\")}: ${name}`}"]) expect(typedIn(translated)).toEqual([]);
  });

  it("leave <main> to the root layout", () => {
    expect(components.filter(({ text }) => /<main\b/.test(text.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, ""))).map(({ path }) => path)).toEqual(["src/app/layout.tsx"]);
  });

  it("give every page a title", () => {
    const untitled = globSync("src/app/**/page.tsx").filter((page) => {
      // The landing page has the site's own.
      if (page === "src/app/page.tsx") return false;
      const beside = join(dirname(page), "layout.tsx");
      const own = [page, ...(existsSync(beside) ? [beside] : [])];
      return !own.some((path) => /export (const metadata|const generateMetadata|async function generateMetadata)/.test(readFileSync(path, "utf8")));
    });

    expect(untitled).toEqual([]);
  });
});

// ─── The pages ───────────────────────────────────────────

type Tag = { name: string; attributes: Record<string, string>; children: (Tag | string)[]; parent: Tag | null };

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const plain = (text: string) => text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** What React wrote, which is always well formed, as a tree. */
function tree(html: string): Tag {
  const root: Tag = { name: "", attributes: {}, children: [], parent: null };
  let open = root;
  for (const [, comment, closing, name, attributes, text] of html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "").matchAll(/(<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)|<\/([a-z0-9-]+)>|<([a-z0-9-]+)((?:\s+[^\s"'>=]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    if (comment) continue;
    if (text) open.children.push(plain(text));
    else if (closing) open = open.parent ?? root;
    else {
      const tag: Tag = { name, children: [], parent: open, attributes: Object.fromEntries([...attributes.matchAll(/\s+([^\s"'>=]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, plain(value ?? "")])) };
      open.children.push(tag);
      if (!VOID.has(name)) open = tag;
    }
  }
  return root;
}

const all = (tag: Tag): Tag[] => tag.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...all(child)]));
const up = (tag: Tag): Tag[] => (tag.parent ? [tag.parent, ...up(tag.parent)] : []);
const spoken = (tag: Tag): string =>
  tag.attributes["aria-hidden"] === "true" ? "" : (tag.attributes["aria-label"] ?? tag.attributes.alt ?? tag.children.map((child) => (typeof child === "string" ? child : spoken(child))).join(" "));
const show = (tag: Tag) => `<${tag.name}${Object.entries(tag.attributes).filter(([key]) => key !== "class" && key !== "style").map(([key, value]) => ` ${key}="${value}"`).join("")}>`;

/** What is wrong with a page, one line each. */
function faults(html: string): string[] {
  const tags = all(tree(html)).filter((tag) => ![tag, ...up(tag)].some((around) => around.attributes["aria-hidden"] === "true" || "hidden" in around.attributes));
  const named = (name: string) => tags.filter((tag) => tag.name === name);
  const ids = new Map<string, number>();
  for (const { attributes } of all(tree(html))) if (attributes.id) ids.set(attributes.id, (ids.get(attributes.id) ?? 0) + 1);
  const found: string[] = [];
  const nameOf = (tag: Tag) =>
    (tag.attributes["aria-labelledby"] ?? "")
      .split(" ")
      .flatMap((id) => tags.filter((other) => id && other.attributes.id === id).map(spoken))
      .concat(spoken(tag))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

  if (named("main").length !== 1) found.push(`${named("main").length} <main>`);
  if (named("h1").length !== 1) found.push(`${named("h1").length} <h1>`);
  tags
    .filter((tag) => /^h[1-6]$/.test(tag.name))
    .forEach((tag, index, headings) => {
      const before = index === 0 ? 0 : Number(headings[index - 1].name[1]);
      if (Number(tag.name[1]) > before + 1) found.push(`<${tag.name}> after <h${before}>: ${spoken(tag).trim()}`);
      if (!spoken(tag).trim()) found.push(`empty ${show(tag)}`);
    });

  for (const tag of tags) {
    const { attributes } = tag;
    if (["input", "select", "textarea"].includes(tag.name) && attributes.type !== "hidden") {
      const labels = tags.filter((label) => label.name === "label" && ((attributes.id && label.attributes.for === attributes.id) || up(tag).includes(label)));
      const name = attributes["aria-label"] ?? (attributes["aria-labelledby"] ? "by id" : labels.map(spoken).join(" "));
      if (!name.trim()) found.push(`no label: ${show(tag)}`);
    }
    if ((tag.name === "button" || (tag.name === "a" && "href" in attributes) || tag.name === "summary") && !nameOf(tag)) found.push(`no name: ${show(tag)}`);
    if (tag.name === "img" && !("alt" in attributes)) found.push(`no alt: ${show(tag)}`);
    if (tag.name === "nav" && !attributes["aria-label"]) found.push(`no name: ${show(tag)}`);
    for (const key of ["for", "aria-labelledby", "aria-describedby"]) {
      for (const id of (attributes[key] ?? "").split(" ").filter(Boolean)) if (!ids.has(id)) found.push(`${key}="${id}" points at nothing`);
    }
  }
  for (const [id, times] of ids) if (times > 1) found.push(`id "${id}" is on the page ${times} times`);

  // Two buttons that act on different things are not called the same. The one that sends a
  // form is read with its form.
  const names = named("button").filter((tag) => tag.attributes.type !== "submit").map(nameOf);
  for (const name of new Set(names)) if (names.filter((other) => other === name).length > 1) found.push(`two buttons are called "${name}"`);
  return found;
}

const params = <P,>(values: P) => ({ params: Promise.resolve(values) });
const query = <Q,>(values: Q) => ({ searchParams: Promise.resolve(values) });

/** A page inside the layouts around it, as the server sends it. */
async function html(path: string, page: Promise<{ default: unknown }>, props: object = {}): Promise<string> {
  at.pathname = path;
  const Page = (await page).default as (props: object) => ReactNode;
  // A page the server draws is called; one that is drawn in the browser is an element.
  let inner: ReactNode = Page.constructor.name === "AsyncFunction" ? await Page(props) : createElement(Page, props);
  if (path.startsWith("/admin")) inner = (await (await import("@/app/admin/layout")).default({ children: inner })) as ReactNode;
  const layout = await (await import("@/app/layout")).default({ children: inner });
  const { prelude } = await prerender(layout);
  return new Response(prelude as ReadableStream).text();
}

type Scene = Awaited<ReturnType<typeof buildScene>>;

async function buildScene() {
  const building = await createBuilding({ name: "Test House" });
  const issues = await createSection(building.id, { slug: "issues", name: "Issues", hasIssueTracking: true });
  const organizing = await createSection(building.id, { slug: "organizing", name: "Quiet organizing", tenantOnly: true });
  const account = { isRegistered: true, qrTokenCreatedAt: new Date("2026-01-01T00:00:00Z") };
  const unit = await createUnit(building.id, { ...account, label: "1A", email: "unit-1a@example.test", username: "unit_1a" });
  const neighbor = await createUnit(building.id, { ...account, label: "2B", email: "unit-2b@example.test", username: "unit_2b" });
  // Forwarding is on for both, so that /admin/notifications draws its list of sections.
  const rep = await createAdmin("tenant_rep", building.id, { autoForwardPosts: true });
  const mgmt = await createAdmin("mgmt_rep", building.id, { autoForwardPosts: true });
  const system = await createAdmin("system_admin", null);
  // No built-in role keeps a board's records: a role a system admin defined does.
  const board = await createAdminWithRole(await createRole({ name: "Board Member" }), building.id);

  const post = await createPost(issues, { unitId: unit.id, title: "La puerta no cierra", body: "Desde el sábado.", language: "es", status: "reported" });
  await createPost(issues, { unitId: neighbor.id, title: "No heat", isPinned: true });
  await createPost(organizing, { unitId: unit.id, title: "Before the hearing" });
  const draft = await createPost(issues, { unitId: unit.id, visibility: "draft", title: "Not yet" });
  await createComment(post.id, { unitId: neighbor.id, body: "المصعد أيضا", language: "ar" });
  await createComment(post.id, { unitId: unit.id });
  const report = await createReport(building.id, { unitId: unit.id });
  await createReport(building.id, { unitId: unit.id, subject: "A second report" });
  // The pages list documents and never open one: the store they are put in can be any.
  await createVaultDocument(new Map(), { buildingId: building.id, audience: "tenants" }, { title: "House rules" });
  await createVaultDocument(new Map(), { buildingId: building.id, audience: "everyone" }, { title: "Boiler certificate" });
  await createSkillListing(neighbor);
  await createLocalResource(building.id);
  await createLocalResource(building.id, { name: "Second Bakery" });
  await setMode(building.id, "association");
  const meeting = await createMeeting(building);
  const motion = await createOpenMotion(building, [{ unit }, { unit: neighbor }]);
  await createDraft(building);
  await createCommittee(building, "Boiler", [unit]);
  await createCommittee(building, "Garden");
  return { building, issues, organizing, unit, neighbor, rep, mgmt, system, board, post, draft, report, meeting, motion };
}

/** The building as a co-op, with what its board keeps: figures for two years, and what a unit's vote weighs. */
async function asCoop({ building, unit }: Scene) {
  await setMode(building.id, "coop");
  await createWeight(unit, { shares: 120 });
  await createFigure(building);
  await createFigure(building, { kind: "expense", name: "Boiler", plannedCents: null, actualCents: BigInt(250_000) });
  await createFigure(building, { year: 2026, name: "Reserve" });
}

/** The building's public page, open, with enough on it for every part to be drawn. */
async function withPublicPage({ building, issues, unit }: Scene) {
  const company = { managementCompany: "Acme Realty", totalUnits: 20 };
  await prisma.building.update({ where: { id: building.id }, data: { ...company, publicSlug: "test-house" } });
  await createBuilding({ ...company, name: "Next House", publicSlug: "next-house" });
  for (let n = 0; n < 6; n++) await createPost(issues, { unitId: unit.id, status: "reported", createdAt: new Date("2026-01-02T00:00:00Z") });
  await prisma.buildingRecord.create({ data: { buildingId: building.id, recordType: "hpd_violations", url: "https://hpdonline.nyc.gov/hpdonline/building/1/violations", label: "HPD violations" } });
  return "test-house";
}

/**
 * The messages page is drawn in the browser, from what only the browser can read: the server
 * sends its title and "Loading". What it shows then is drawn here from data that has something
 * to show in every part of it.
 */
const messages = (() => {
  const day = "2026-12-20";
  const stranger = (n: number): Stranger => ({ line: `${n} key`, id: `browser-${n}`, name: `1000${n}`, day });
  const person = (account: string, overrides: Partial<Listed> = {}): Listed => ({ account, household: true, name: account, role: null, open: true, earlier: false, blocked: false, unread: 0, ...overrides });
  const people = [
    person("2B", { unread: 3 }),
    person("3A", { open: false }),
    person("4C", { earlier: true, open: false }),
    person("5B", { blocked: true }),
    person("rep", { household: false, name: "Rosa", role: "tenant_rep" }),
    person("gone", { household: false, name: null, open: false }),
  ];
  const view: View = {
    browsers: [{ id: "browser-1", name: "10001", day, here: true }, { id: "browser-2", name: "10002", day, here: false }, { id: "browser-3", name: "10003", day, here: false }],
    news: [stranger(2), stranger(3)],
    email: false,
    wrongClock: true,
    people,
    conversation: null,
  };
  const conversation = (of: Listed): Conversation => ({
    person: of,
    // One of them is an account under a known name, the others have changed.
    news: { browsers: [stranger(4), stranger(5)], before: of === people[0] ? null : { name: "9Z", role: null }, another: of === people[0] },
    messages: [
      { id: "one", mine: false, at: Date.UTC(2026, 11, 20, 12), text: "المصعد معطل" },
      { id: "two", mine: true, at: Date.UTC(2026, 11, 20, 13), text: "https://example.test/<b>" },
    ],
    held: 1,
    unreadable: 2,
    number: Array.from({ length: 12 }, (_, n) => String(n).repeat(5).slice(0, 5)),
    stands: { ours: ["browser-1 key"], theirs: ["browser-4 key"] },
    compared: "changed",
  });
  const nothing = () => {};
  const actions: Actions = { turnOn: nothing, enter: nothing, leave: nothing, again: nothing, send: async () => null, accept: nothing, acceptOwn: nothing, confirm: nothing, remove: nothing, deleteConversation: nothing, block: nothing, email: nothing };
  const props = { view, arrived: true, busy: false, actions };
  const drawn = (...parts: ReactNode[]) => html("/messages", Promise.resolve({ default: async () => createElement(Fragment, null, createElement("h1", null, "Title"), ...parts) }));
  return {
    off: (household: boolean) => drawn(createElement(MessagesOff, { household, username: "unit_1a", arrived: true, busy: false, refused: "crowded", actions })),
    list: (household: boolean) => drawn(createElement(Stale, { reason: "offline", actions }), createElement(MessagesList, { ...props, household })),
    empty: () => drawn(createElement(MessagesList, { ...props, household: true, view: { ...view, news: [], wrongClock: false, people: [] } })),
    /** The conversation with each of the people in the list. */
    conversations: (household: boolean) => people.map((of) => () => drawn(createElement(MessagesConversation, { ...props, household, person: of, view: { ...view, conversation: conversation(of) } }))),
    number: () => drawn(createElement(SafetyNumber, { groups: conversation(people[0]).number })),
  };
})();

type Visitor = "nobody" | "unit" | "rep" | "mgmt" | "system" | "board";
type Row = [path: string, visitors: Visitor[], draw: (scene: Scene) => Promise<string>];

const PAGES: Row[] = [
  ["/login", ["nobody"], () => html("/login", import("@/app/login/page"))],
  ["/admin/login", ["nobody"], () => html("/admin/login", import("@/app/admin/login/page"))],
  ["/auth/forgot-password", ["nobody"], () => html("/auth/forgot-password", import("@/app/auth/forgot-password/page"), query({}))],
  ["/auth/reset-password", ["nobody"], () => html("/auth/reset-password", import("@/app/auth/reset-password/page"))],
  ["/auth/invalid", ["nobody"], () => html("/auth/invalid", import("@/app/auth/invalid/page"))],
  ["/ (landing)", ["nobody"], () => html("/", import("@/app/page"))],
  ["not found", ["nobody", "unit"], () => html("/nowhere", import("@/app/not-found"))],
  ["/dashboard", ["unit", "rep", "mgmt"], () => html("/dashboard", import("@/app/dashboard/page"))],
  ["/section/[slug]", ["unit", "rep", "mgmt"], () => html("/section/issues", import("@/app/section/[slug]/page"), { ...params({ slug: "issues" }), ...query({}) })],
  ["/post/[id]", ["unit", "rep", "mgmt"], ({ post }) => html(`/post/${post.id}`, import("@/app/post/[id]/page"), params({ id: post.id }))],
  ["/post/[id], a draft", ["unit"], ({ draft }) => html(`/post/${draft.id}`, import("@/app/post/[id]/page"), params({ id: draft.id }))],
  ["/post/[id]/print", ["unit", "rep"], ({ post }) => html(`/post/${post.id}/print`, import("@/app/post/[id]/print/page"), params({ id: post.id }))],
  ["/new-post", ["unit"], () => html("/new-post", import("@/app/new-post/page"), query({ section: "issues" }))],
  ["/reports", ["unit", "rep"], () => html("/reports", import("@/app/reports/page"))],
  ["/reports/[id]", ["unit", "rep"], ({ report }) => html(`/reports/${report.id}`, import("@/app/reports/[id]/page"), params({ id: report.id }))],
  ["/reports/[id]/print", ["unit"], ({ report }) => html(`/reports/${report.id}/print`, import("@/app/reports/[id]/print/page"), params({ id: report.id }))],
  ["/send-report", ["unit"], () => html("/send-report", import("@/app/send-report/page"))],
  ["/settings", ["unit", "rep", "mgmt"], () => html("/settings", import("@/app/settings/page"))],
  ["/register", ["nobody"], () => html("/register", import("@/app/register/page"))],
  ["/building/[slug]", ["nobody", "mgmt"], async (scene) => html("/building/test-house", import("@/app/building/[slug]/page"), params({ slug: await withPublicPage(scene) }))],
  ["/vault", ["unit", "rep", "mgmt"], () => html("/vault", import("@/app/vault/page"))],
  ["/audit-log", ["unit"], () => html("/audit-log", import("@/app/audit-log/page"), query({}))],
  ["/mutual-aid/skills", ["unit", "rep"], () => html("/mutual-aid/skills", import("@/app/mutual-aid/skills/page"))],
  ["/mutual-aid/resources", ["unit", "rep"], () => html("/mutual-aid/resources", import("@/app/mutual-aid/resources/page"))],
  ["/governance", ["unit", "rep"], () => html("/governance", import("@/app/governance/page"))],
  ["/governance/offices", ["unit", "rep"], () => html("/governance/offices", import("@/app/governance/offices/page"))],
  ["/governance/meetings/[id]", ["unit", "rep"], ({ meeting }) => html(`/governance/meetings/${meeting.id}`, import("@/app/governance/meetings/[id]/page"), params({ id: meeting.id }))],
  ["/governance/motions/[id]", ["unit", "rep"], ({ motion }) => html(`/governance/motions/${motion.id}`, import("@/app/governance/motions/[id]/page"), params({ id: motion.id }))],
  ["/governance/finances", ["unit", "rep", "board"], async (scene) => (await asCoop(scene), html("/governance/finances", import("@/app/governance/finances/page")))],
  ["/governance/weights", ["board"], async (scene) => (await asCoop(scene), html("/governance/weights", import("@/app/governance/weights/page")))],
  ["/messages", ["unit", "rep"], () => html("/messages", import("@/app/messages/page"))],
  ["/messages, not turned on, for a unit", ["unit"], () => messages.off(true)],
  ["/messages, not turned on, for an admin", ["rep"], () => messages.off(false)],
  ["/messages, the list, for a unit", ["unit"], () => messages.list(true)],
  ["/messages, the list, for an admin", ["rep"], () => messages.list(false)],
  ["/messages, the list with nobody on it", ["unit"], () => messages.empty()],
  ...messages.conversations(true).map((draw, n): Row => [`/messages, conversation ${n + 1}, for a unit`, ["unit"], draw]),
  ...messages.conversations(false).map((draw, n): Row => [`/messages, conversation ${n + 1}, for an admin`, ["rep"], draw]),
  ["/messages, the safety number", ["unit"], () => messages.number()],
  ["/admin", ["rep", "mgmt"], () => html("/admin", import("@/app/admin/page"))],
  ["/admin/notifications", ["rep", "mgmt"], () => html("/admin/notifications", import("@/app/admin/notifications/page"))],
  ["/admin/admins", ["rep"], () => html("/admin/admins", import("@/app/admin/admins/page"))],
  ["/admin/public-page", ["rep"], () => html("/admin/public-page", import("@/app/admin/public-page/page"))],
  ["/admin/moderation", ["rep"], () => html("/admin/moderation", import("@/app/admin/moderation/page"))],
  ["/admin/system", ["system"], () => html("/admin/system", import("@/app/admin/system/page"))],
  ["/admin/system/buildings", ["system"], () => html("/admin/system/buildings", import("@/app/admin/system/buildings/page"))],
  ["/admin/system/buildings/[buildingId]", ["system"], ({ building }) => html(`/admin/system/buildings/${building.id}`, import("@/app/admin/system/buildings/[buildingId]/page"), params({ buildingId: building.id }))],
  ["/admin/system/roles", ["system"], () => html("/admin/system/roles", import("@/app/admin/system/roles/page"))],
  ["/admin/onboard", ["system"], () => html("/admin/onboard", import("@/app/admin/onboard/page"))],
];

let scene: Scene;

async function enterAs(visitor: Visitor) {
  signOut();
  if (visitor === "unit") await signInAsUnit(scene.unit);
  if (visitor === "rep") await signInAsAdmin(scene.rep);
  if (visitor === "mgmt") await signInAsAdmin(scene.mgmt);
  if (visitor === "system") await signInAsAdmin(scene.system);
  if (visitor === "board") await signInAsAdmin(scene.board);
}

const read = (language: string) => requestCookies.set(LANG_COOKIE, language);

async function newScene() {
  await resetDatabase();
  scene = await buildScene();
}

describe("a page", () => {
  beforeEach(newScene);

  it.each(PAGES.flatMap(([path, visitors, draw]) => visitors.map((visitor) => ({ path, visitor, draw }))))(
    "$path, shown to $visitor, has one main part, one title, and a name for everything in it",
    async ({ visitor, draw }) => {
      await enterAs(visitor);

      expect(faults(await draw(scene))).toEqual([]);
    },
  );

  it("is looked at closely enough to find each fault", () => {
    const page = (body: string) => faults(`<html><body><main><h1>Title</h1>${body}</main></body></html>`);

    expect(page('<label for="a">Name</label><input id="a"/><button>Save</button>')).toEqual([]);
    expect(page('<input id="a" placeholder="Name"/>')).toEqual(['no label: <input id="a" placeholder="Name">']);
    expect(page('<label>Name <input type="checkbox"/></label>')).toEqual([]);
    expect(page('<button><svg aria-hidden="true"><title>Close</title></svg></button>')).toEqual(["no name: <button>"]);
    expect(page('<img src="/a.jpg"/>')).toEqual(['no alt: <img src="/a.jpg">']);
    expect(page("<h3>Skipped</h3>")).toEqual(["<h3> after <h1>: Skipped"]);
    expect(page('<p id="a"></p><p id="a"></p>')).toEqual(['id "a" is on the page 2 times']);
    expect(page('<input aria-label="Name" aria-describedby="b"/>')).toEqual(['aria-describedby="b" points at nothing']);
    expect(page("<button>Delete</button><button>Delete</button>")).toEqual(['two buttons are called "Delete"']);
    expect(faults("<html><body><h1>One</h1><h1>Two</h1></body></html>")).toEqual(["0 <main>", "2 <h1>"]);
  });
});

describe("the language of a page and of what is in it", () => {
  beforeEach(newScene);

  const postPage = () => html(`/post/${scene.post.id}`, import("@/app/post/[id]/page"), params({ id: scene.post.id }));
  const languageOf = (page: string, text: string) => {
    const tags = all(tree(page)).filter((tag) => tag.children.some((child) => typeof child === "string" && child.includes(text)));
    return tags.map((tag) => [tag, ...up(tag)].find((around) => around.attributes.lang)?.attributes.lang);
  };

  it.each([
    ["en", "ltr"],
    ["bn", "ltr"],
    ["ar", "rtl"],
    ["yi", "rtl"],
  ])("is on its root: %s, %s", async (language, direction) => {
    await enterAs("unit");
    read(language);

    const root = all(tree(await postPage())).find((tag) => tag.name === "html");

    expect(root?.attributes).toMatchObject({ lang: language, dir: direction });
  });

  it("is said of a post and a comment written in another one", async () => {
    await enterAs("unit");
    const page = await postPage();

    expect(new Set(languageOf(page, "La puerta no cierra"))).toEqual(new Set(["es"]));
    expect(languageOf(page, "Desde el sábado.")).toEqual(["es"]);
    expect(languageOf(page, "المصعد أيضا")).toEqual(["ar"]);
  });

  it("is said of them on a list, and on the printed record", async () => {
    await enterAs("unit");
    const list = await html("/section/issues", import("@/app/section/[slug]/page"), { ...params({ slug: "issues" }), ...query({}) });
    const print = await html(`/post/${scene.post.id}/print`, import("@/app/post/[id]/print/page"), params({ id: scene.post.id }));

    expect(languageOf(list, "La puerta no cierra")).toEqual(["es"]);
    expect(languageOf(print, "La puerta no cierra")).toEqual(["es"]);
    expect(languageOf(print, "المصعد أيضا")).toEqual(["ar"]);
  });
});

describe("the messages", () => {
  beforeEach(newScene);

  it.each(["en", "ar"])("show a text as it was written, in the direction of its letters, to a reader of %s: not as a link, and not to be translated", async (language) => {
    await enterAs("unit");
    read(language);
    const page = all(tree(await messages.conversations(true)[0]()));

    for (const text of ["المصعد معطل", "https://example.test/<b>"]) {
      const [shown, ...more] = page.filter((tag) => tag.children.includes(text));
      expect(more).toEqual([]);
      expect(shown).toMatchObject({ name: "p", attributes: { dir: "auto", lang: "", translate: "no" } });
      expect(up(shown).map(({ name }) => name)).not.toContain("a");
    }
  });

  it("have a number that is read out digit by digit, and is the same signs from left to right in every language", async () => {
    await enterAs("unit");
    read("ar");
    const page = all(tree(await messages.number()));

    const spelled = page.find((tag) => tag.children.some((child) => typeof child === "string" && child.startsWith("0 0 0 0 0, 1 1 1 1 1, ")));
    expect(spelled && up(spelled)[0].attributes).toMatchObject({ dir: "ltr" });
    const [list] = page.filter((tag) => tag.name === "ol" && tag.attributes["aria-hidden"] === "true");
    expect(all(list).filter(({ name }) => name === "li").map(({ children }) => children[0])).toHaveLength(12);
  });
});

describe("what is said and not shown", () => {
  beforeEach(newScene);

  it("tells a management rep nothing the page keeps from it", async () => {
    await enterAs("mgmt");

    for (const [path, visitors, draw] of PAGES.filter(([, visitors]) => visitors.includes("mgmt"))) {
      const page = await draw(scene);
      const hidden = ["Quiet organizing", "Before the hearing", "Not yet", "House rules", "Tenant-only", "tenant-only"].filter((text) => page.includes(text));
      // The interface strings are sent to every visitor, so the words are looked for in the page's own text and names.
      const said = all(tree(page)).flatMap((tag) => [...Object.values(tag.attributes), ...tag.children.filter((child) => typeof child === "string")]);
      expect({ path, visitors: visitors.length > 0, hidden: hidden.filter((text) => said.some((each) => String(each).includes(text))) }).toEqual({ path, visitors: true, hidden: [] });
    }
  });
});
