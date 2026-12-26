import type { NextConfig } from "next";

// A percent-escape that cannot be decoded: a "%" without two hex digits after it, or bytes
// that are not UTF-8 ("/post/%E0%A4%A", "/auth/%FF"). Next.js decodes the parts of an address
// when it finds the page or the route for it, and answers 500 for one of these, before any
// code of the site runs. What follows is every piece a path can be made of that does decode
// (RFC 3629), so that a path which is not made of them alone can be told apart. "%00" is
// left out of the pieces on purpose: it decodes, to a NUL character, which a route is then
// handed in an id and which Postgres cannot look up.
const HEX = "[0-9A-Fa-f]";
const TAIL = `%[89ABab]${HEX}`;
const DECODABLE = [
  "[^%]",
  `%0[1-9A-Fa-f]`,
  `%[1-7]${HEX}`,
  `%[Cc][2-9A-Fa-f]${TAIL}`,
  `%[Dd]${HEX}${TAIL}`,
  `%[Ee]0%[ABab]${HEX}${TAIL}`,
  `%[Ee][1-9A-Ca-cEeFf]${TAIL}${TAIL}`,
  `%[Ee][Dd]%[89]${HEX}${TAIL}`,
  `%[Ff]0%[9ABab]${HEX}${TAIL}${TAIL}`,
  `%[Ff][1-3]${TAIL}${TAIL}${TAIL}`,
  `%[Ff]4%8${HEX}${TAIL}${TAIL}`,
].join("|");

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.public.blob.vercel-storage.com",
      },
    ],
  },
  // src/proxy.ts marks a request for messages by somebody they do not exist for. It is sent to
  // an address that leads nowhere, and gets the answer any made-up address gets. Done here,
  // because a rewrite in the proxy itself is announced in a header of the answer.
  rewrites: async () => ({
    beforeFiles: ["/messages", "/api/messages"].map((source) => ({ source, has: [{ type: "header" as const, key: "x-leads-nowhere", value: "1" }], destination: "/leads-nowhere" })),
    // An address that cannot be decoded, or holds a NUL character, leads nowhere too: it gets
    // the site's 404 instead of a bare 500. These are tried after the files and the fixed pages, and before the pages
    // and routes with a part in brackets, which is where such an address would be decoded.
    afterFiles: [{ source: `/:undecodable((?!(?:${DECODABLE})*$).*)`, destination: "/leads-nowhere" }],
    fallback: [],
  }),
};

export default nextConfig;
