import { describe, expect, it } from "vitest";

import { es, interpolate, t, type TranslationKey } from "./es";

describe("t", () => {
  it("returns the text for a nested key", () => {
    expect(t("app.name")).toBe("Corralón");
    expect(t("roles.warehouse.title")).toBe(es.roles.warehouse.title);
  });

  it("throws on a key that is not a text", () => {
    expect(() => t("roles.counter" as TranslationKey)).toThrow(
      "Missing translation: roles.counter",
    );
    expect(() => t("nope.nothing.here" as TranslationKey)).toThrow(
      "Missing translation: nope.nothing.here",
    );
  });
});

describe("interpolate", () => {
  it("replaces known placeholders and keeps unknown ones", () => {
    expect(interpolate("Hola {name}, tenés {count} remitos", { name: "Ana", count: 3 })).toBe(
      "Hola Ana, tenés 3 remitos",
    );
    expect(interpolate("Falta {other}", {})).toBe("Falta {other}");
  });
});
