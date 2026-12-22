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
  // src/proxy.ts marks a request for a page by somebody it is not for. It is sent to an address
  // that leads nowhere, and gets the answer any made-up address gets. Done here, because a
  // rewrite in the proxy itself is announced in a header of the answer.
  rewrites: async () => ({
    beforeFiles: [{ source: "/:path*", has: [{ type: "header", key: "x-leads-nowhere", value: "1" }], destination: "/leads-nowhere/:path*" }],
    afterFiles: [],
    fallback: [],
  }),
};

export default nextConfig;
