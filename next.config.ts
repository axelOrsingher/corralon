import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // The importer posts the file (up to 15 MB, MAX_IMPORT_FILE_BYTES) to its server actions
    // with every step (DECISIONES 47). Both limits leave room for the multipart overhead; the
    // proxy one matters because src/proxy.ts runs on every route and buffers the body.
    serverActions: { bodySizeLimit: "16mb" },
    proxyClientMaxBodySize: "16mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
