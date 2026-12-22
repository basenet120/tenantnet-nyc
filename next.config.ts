import type { NextConfig } from "next";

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
    afterFiles: [],
    fallback: [],
  }),
};

export default nextConfig;
