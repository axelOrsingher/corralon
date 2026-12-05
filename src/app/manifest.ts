import type { MetadataRoute } from "next";

import { t } from "@/i18n/es";

/**
 * Web app manifest (`/manifest.webmanifest`): makes the app installable (DECISIONES 15 and 90).
 * No service worker yet, so it does not work offline. Served WITHOUT login: src/proxy.ts lets
 * this file and the icons in public/icons through (the `matcher` of its `config`).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: t("app.name"),
    short_name: t("app.name"),
    description: t("app.description"),
    lang: "es-AR",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#171717",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
