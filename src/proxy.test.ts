import { describe, expect, it } from "vitest";

import { config } from "./proxy";

/**
 * The proxy runs for a path when it matches `config.matcher`. Next compiles each matcher as a
 * path pattern whose single group is this regular expression, anchored at both ends; the test
 * does the same, so a change to the matcher that lets a protected path through fails here.
 */
function proxyRunsFor(pathname: string): boolean {
  return config.matcher.some((matcher) => new RegExp(`^${matcher}$`).test(pathname));
}

describe("proxy matcher", () => {
  it("lets the web app manifest and its icons through without login (DECISIONES 90)", () => {
    for (const path of [
      "/manifest.webmanifest",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/icons/icon-maskable-512.png",
      "/favicon.ico",
      "/_next/static/chunks/main.js",
    ]) {
      expect(proxyRunsFor(path), path).toBe(false);
    }
  });

  it("keeps everything else behind the session", () => {
    for (const path of [
      "/",
      "/login",
      "/mostrador",
      "/mostrador/comprobantes/12",
      "/documentos/12/pdf",
      "/admin/reportes/ventas/csv",
      "/mostrador/cuenta-corriente/3/resumen.pdf",
      "/manifest.webmanifest/x",
      "/icons/secret.pdf",
      "/icons/icon-192.png/x",
      "/mostrador/icons/icon-192.png",
      "/manifest.json",
    ]) {
      expect(proxyRunsFor(path), path).toBe(true);
    }
  });
});
