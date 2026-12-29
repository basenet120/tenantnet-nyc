import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

// An address with a percent-escape that cannot be decoded ("/post/%E0%A4%A") was answered 500
// by Next.js itself, wherever a page or a route has a part in brackets, and one with an
// encoded NUL character ("/auth/%00") by every route that looked its id up: Postgres cannot.
// next.config.ts sends such an address to the one that leads nowhere, for the site's 404. This checks the pattern
// it does that with against what the decoding itself accepts. That the build answers 404 is
// checked by hand: nothing here runs the router.

type Rewrites = { beforeFiles: object[]; afterFiles: { source: string; destination: string }[]; fallback: object[] };

async function undecodable() {
  const { afterFiles } = (await nextConfig.rewrites!()) as Rewrites;
  expect(afterFiles).toHaveLength(1);
  const [{ source, destination }] = afterFiles;
  expect(destination).toBe("/leads-nowhere");
  // "/:name(pattern)": the pattern is what the rest of the path, after its first slash, is held against.
  const pattern = /^\/:undecodable\((.*)\)$/.exec(source)?.[1];
  if (!pattern) throw new Error(`Not the source expected: ${source}`);
  const matches = new RegExp(`^/(?:${pattern})$`);
  return (path: string) => matches.test(path);
}

/** Whether decoding the path throws, part by part, as the router decodes it, or gives a NUL character. */
const throws = (path: string) =>
  path.split("/").some((part) => {
    try {
      return decodeURIComponent(part).includes("\0");
    } catch {
      return true;
    }
  });

describe("an address that cannot be decoded", () => {
  it.each([
    "/post/%E0%A4%A", // the one that was reported
    "/post/%",
    "/post/%4",
    "/post/%zz",
    "/post/abc%",
    "/post/%FF", // no UTF-8 starts with this byte
    "/post/%80", // a byte that only continues
    "/post/%E0%A4", // cut short
    "/post/%C0%AF", // "/" written too long
    "/post/%ED%A0%80", // half of a surrogate pair
    "/post/%F4%90%80%80", // past the last code point
    "/a/b/%E0%A4%A/c",
    "/%E0",
    "/auth/%00", // decodes, to what the database cannot look up
    "/api/admin/posts/a%00b",
  ])("leads nowhere: %s", async (path) => {
    expect(throws(path)).toBe(true);
    expect((await undecodable())(path)).toBe(true);
  });

  it.each([
    "/",
    "/post/5f0c1c3e-0b5e-4b7e-9d53-0f6f3f1d2a11",
    "/section/caf%C3%A9",
    "/section/a%20b",
    "/post/%01",
    "/post/%7F",
    "/post/%E0%A4%80",
    "/post/%ED%9F%BF",
    "/post/%EE%80%80",
    "/post/%F0%9F%98%80",
    "/post/%F4%8F%BF%BF",
    "/post/100%25",
    "/a%2Fb",
    "/admin/system/buildings/x/y",
  ])("is left to its page: %s", async (path) => {
    expect(throws(path)).toBe(false);
    expect((await undecodable())(path)).toBe(false);
  });

  it("is told apart from one that can be, for every path tried", async () => {
    const leadsNowhere = await undecodable();
    // A generator with a fixed seed, so that a failure can be had again.
    let seed = 20261225;
    const random = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 8) % below;
    };
    const hex = (byte: number) => `%${byte.toString(16).padStart(2, "0")[random(2) ? "toUpperCase" : "toLowerCase"]()}`;
    const pieces = [
      () => "abc-123",
      () => "/",
      () => "%",
      () => `%${"0123456789abcdefABCDEFgz"[random(24)]}`,
      // One byte, any byte, and the first ones more often.
      () => hex(random(256)),
      () => hex(random(3)),
      // A code point written as it should be, the edges of each length among them.
      () => encodeURIComponent(String.fromCodePoint([0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff, 0x10000, 0x10ffff, random(0xd800), 0xe000 + random(0x10ffff - 0xe000)][random(11)])),
      // A lead byte and what follows it, each from where the mistakes are.
      () => [0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe1, 0xec, 0xed, 0xee, 0xef, 0xf0, 0xf1, 0xf3, 0xf4, 0xf5, 0xff][random(16)],
      () => [0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0][random(8)],
    ];
    const piece = (): string => {
      const made = pieces[random(pieces.length)]();
      return typeof made === "number" ? hex(made) : made;
    };

    let undecodablePaths = 0;
    for (let n = 0; n < 40_000; n++) {
      const path = `/${Array.from({ length: 1 + random(6) }, piece).join("")}`;
      const expected = throws(path);
      if (expected) undecodablePaths++;
      if (leadsNowhere(path) !== expected) throw new Error(`${path}: decoding ${expected ? "throws" : "works"}, and the pattern says ${leadsNowhere(path) ? "nowhere" : "its page"}`);
    }
    // Both kinds were tried, in numbers.
    expect(undecodablePaths).toBeGreaterThan(5_000);
    expect(40_000 - undecodablePaths).toBeGreaterThan(5_000);
  });
});
