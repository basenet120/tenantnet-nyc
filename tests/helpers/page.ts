import { expect, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

// Pages are async Server Components. Vitest cannot render them, but it can call them:
// a page that refuses throws, and a page that answers returns the elements it built.

/** What `notFound()` throws. */
export const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

/** What `redirect(path)` throws. */
export const redirectTo = (path: string) => ({ digest: expect.stringMatching(`^NEXT_REDIRECT;[a-z]+;${path};`) });

type Element = { type: unknown; props: Record<string, unknown> };

const isElement = (node: unknown): node is Element =>
  node !== null && typeof node === "object" && typeof (node as { $$typeof?: unknown }).$$typeof === "symbol";

/**
 * Every string and number the page handed to the elements it returned, as one text. Nothing
 * is rendered, so this reads props: enough to tell which posts a page was about to show.
 */
export function pageText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (node instanceof Date) return node.toISOString();
  if (Array.isArray(node)) return node.map(pageText).join(" ");
  if (node !== null && typeof node === "object") {
    return Object.values(isElement(node) ? node.props : node).map(pageText).join(" ");
  }
  return "";
}

/** The props of every `<Name ... />` (a component, or a tag such as "img") among the elements a page returned, in order. */
export function elementsNamed(node: unknown, name: string): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsNamed(child, name));
  if (!isElement(node)) return [];
  const own = node.type === name || (typeof node.type === "function" && node.type.name === name) ? [node.props] : [];
  return [...own, ...Object.values(node.props).flatMap((value) => elementsNamed(value, name))];
}

async function rowsRead(models: unknown[], page: () => Promise<unknown>): Promise<string> {
  const reads = models.flatMap((model) => [
    vi.spyOn(model as typeof prisma.post, "findMany"),
    vi.spyOn(model as typeof prisma.post, "findFirst"),
    vi.spyOn(model as typeof prisma.post, "findUnique"),
  ]);
  try {
    await page();
    const rows = await Promise.all(reads.flatMap((read) => read.mock.results.map((result) => result.value)));
    return JSON.stringify(rows);
  } finally {
    reads.forEach((read) => read.mockRestore());
  }
}

/**
 * Runs `page` and returns, as JSON text, every row it read from the posts, comments and
 * units tables (with whatever was loaded alongside). Shows what reached the server's
 * memory, whether or not the page went on to display it.
 */
export const postRowsReadBy = (page: () => Promise<unknown>) => rowsRead([prisma.post, prisma.comment, prisma.unit], page);

/** The same for every table: all the rows `page` read, the caller's own session included. */
export const rowsReadBy = (page: () => Promise<unknown>) =>
  rowsRead(
    Object.values(Prisma.ModelName).map((name) => prisma[(name[0].toLowerCase() + name.slice(1)) as Uncapitalize<typeof name>]),
    page,
  );
