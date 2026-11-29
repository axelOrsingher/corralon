import { describe, expect, it } from "vitest";

import { editDistance, looseNameKey, NameIndex, namesLookAlike } from "./names";

describe("looseNameKey", () => {
  it("drops case, accents, punctuation, spaces and legal suffixes", () => {
    expect(looseNameKey("ACME S.A.")).toBe("acme");
    expect(looseNameKey("Acme SA")).toBe("acme");
    expect(looseNameKey("Acme S.R.L.")).toBe("acme");
    expect(looseNameKey("Acme SRL")).toBe("acme");
    expect(looseNameKey("Corralón del Norte")).toBe("corralondelnorte");
    // Only a suffix after a space: "Cosa" keeps its "sa".
    expect(looseNameKey("Cosa")).toBe("cosa");
  });
});

describe("editDistance", () => {
  it("counts insertions, deletions and substitutions, capped at max + 1", () => {
    expect(editDistance("corralon", "coralon", 2)).toBe(1);
    expect(editDistance("pinturas", "pintura", 2)).toBe(1);
    expect(editDistance("abc", "abc", 2)).toBe(0);
    expect(editDistance("cementos", "hierros", 2)).toBe(3);
    expect(editDistance("a", "abcdef", 2)).toBe(3);
  });
});

describe("namesLookAlike", () => {
  it("is true for the same loose key, or 2 edits on names longer than 5", () => {
    expect(namesLookAlike("ACME S.R.L.", "Acme SA")).toBe(true);
    expect(namesLookAlike("Pinturería Tandil", "Pintureria Tandill")).toBe(true);
    expect(namesLookAlike("Sud", "Sur")).toBe(false);
    expect(namesLookAlike("Hierros", "Maderas")).toBe(false);
  });
});

describe("NameIndex", () => {
  it("finds by id, tells ambiguous names apart and registers new ones once", () => {
    const index = new NameIndex([
      { id: 1, name: "Contado" },
      { id: 2, name: "CONTADO" },
      { id: 3, name: "Mayorista" },
    ]);
    expect(index.find("mayorista")).toEqual({ status: "found", id: 3, name: "Mayorista" });
    expect(index.find("contado")).toEqual({ status: "ambiguous", names: ["Contado", "CONTADO"] });
    expect(index.find("Otra")).toBeNull();
    expect(index.resolve("Nueva Lista")).toEqual({ status: "new", name: "Nueva Lista" });
    expect(index.resolve("NUEVA LISTA")).toEqual({ status: "new", name: "Nueva Lista" });
    expect(index.added).toEqual(["Nueva Lista"]);
  });
});
