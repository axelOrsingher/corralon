import { describe, expect, it } from "vitest";

import { t } from "@/i18n/es";

import { importFields } from "./fields";
import {
  costIncludesVatFromHeader,
  countKnownHeaders,
  isMappingValid,
  suggestMapping,
  suggestOptions,
  validateMapping,
} from "./mapping";
import { normalizeText } from "./text";
import { IMPORT_KINDS } from "./types";

describe("suggestMapping", () => {
  it("maps article headers written in different ways", () => {
    expect(
      suggestMapping("articles", [
        "COD ART",
        "Descripción",
        "Rubro",
        "U.M.",
        "Proveedor",
        "Cód. Proveedor",
        "IVA %",
        "Precio s/IVA",
      ]),
    ).toEqual({
      code: 0,
      description: 1,
      category: 2,
      unit: 3,
      supplier: 4,
      supplier_code: 5,
      vat_rate: 6,
      cost: 7,
    });

    expect(suggestMapping("articles", ["Cód.", "DETALLE", "Unidad", "Costo"])).toEqual({
      code: 0,
      description: 1,
      unit: 2,
      cost: 3,
    });
  });

  it("in a supplier list a plain code is the supplier's code", () => {
    expect(suggestMapping("supplier_price_list", ["Codigo", "Artículo", "P. Lista"])).toEqual({
      supplier_code: 0,
      description: 1,
      cost: 2,
    });
    expect(
      suggestMapping("supplier_price_list", ["Código", "Código interno", "Detalle", "Precio"]),
    ).toEqual({ supplier_code: 0, code: 1, description: 2, cost: 3 });
  });

  it("prefers the price without VAT and leaves the other price column alone", () => {
    expect(
      suggestMapping("supplier_price_list", ["Cod", "Precio c/IVA", "Precio s/IVA"]),
    ).toEqual({ supplier_code: 0, cost: 2 });
    // "IVA" alone never grabs a price column.
    expect(suggestMapping("articles", ["Código", "Descripción", "Costo", "Precio c/IVA"])).toEqual({
      code: 0,
      description: 1,
      cost: 2,
    });
  });

  it("maps customer headers", () => {
    expect(
      suggestMapping("customers", [
        "Razón social",
        "CUIT/DNI",
        "Cond. IVA",
        "Domicilio",
        "Tel.",
        "E-mail",
        "Lista",
        "Observaciones",
      ]),
    ).toEqual({
      legal_name: 0,
      doc_number: 1,
      vat_condition: 2,
      address: 3,
      phone: 4,
      email: 5,
      price_list: 6,
    });
    expect(suggestMapping("customers", ["Cliente", "Tipo Doc.", "Nro. Documento"])).toEqual({
      legal_name: 0,
      doc_type: 1,
      doc_number: 2,
    });
  });

  it("maps opening balance headers", () => {
    expect(suggestMapping("opening_account_balances", ["Cliente", "CUIT", "Saldo"])).toEqual({
      doc_number: 1,
      amount: 2,
    });
    expect(suggestMapping("opening_stock", ["Código", "Descripción", "Stock"])).toEqual({
      code: 0,
      quantity: 2,
    });
    expect(suggestMapping("opening_stockpile", ["CUIT", "Cod. Articulo", "Pendiente"])).toEqual({
      doc_number: 0,
      code: 1,
      quantity: 2,
    });
  });

  it("maps the Spanish label of every field of every kind", () => {
    for (const kind of IMPORT_KINDS) {
      const fields = importFields(kind);
      const labels = fields.map((spec) => t(spec.labelKey));
      expect(new Set(labels.map(normalizeText)).size).toBe(labels.length);
      const mapping = suggestMapping(kind, labels) as Record<string, number>;
      fields.forEach((spec, index) => expect(mapping[spec.key], `${kind}.${spec.key}`).toBe(index));
    }
  });

  it("writes aliases already normalized", () => {
    for (const kind of IMPORT_KINDS) {
      for (const spec of importFields(kind)) {
        for (const alias of spec.aliases) expect(normalizeText(alias)).toBe(alias);
      }
    }
  });
});

describe("validateMapping", () => {
  it("reports required fields without column", () => {
    expect(validateMapping("articles", { code: 0 })).toEqual({
      missingRequired: ["description"],
      missingOneOf: [],
      sameColumn: [],
    });
    expect(isMappingValid("articles", { code: 0, description: 1 })).toBe(true);
  });

  it("a supplier list needs one of the two codes", () => {
    expect(validateMapping("supplier_price_list", { cost: 2 }).missingOneOf).toEqual([
      ["supplier_code", "code"],
    ]);
    expect(isMappingValid("supplier_price_list", { code: 0, cost: 2 })).toBe(true);
    expect(isMappingValid("supplier_price_list", { supplier_code: 0, cost: 2 })).toBe(true);
  });

  it("reports two fields on one column", () => {
    expect(validateMapping("articles", { code: 0, description: 0 }).sameColumn).toEqual([
      ["code", "description"],
    ]);
  });
});

describe("suggestMapping: sale prices are never the cost", () => {
  it("skips sale-price headers when suggesting the cost", () => {
    for (const header of [
      "Precio venta",
      "Precio de venta",
      "PVP",
      "P.V.P.",
      "Precio final",
      "Precio público",
      "Contado",
      "Lista 1",
      "Precio lista 2",
      "Mayorista",
    ]) {
      expect(suggestMapping("articles", ["Código", "Descripción", header]), header).toEqual({
        code: 0,
        description: 1,
      });
      expect(suggestMapping("supplier_price_list", ["Código", header]), header).toEqual({
        supplier_code: 0,
      });
    }
  });

  it("picks the cost next to a sale price", () => {
    expect(
      suggestMapping("articles", ["Código", "Descripción", "Precio venta", "Costo"]),
    ).toEqual({ code: 0, description: 1, cost: 3 });
    expect(suggestMapping("supplier_price_list", ["Código", "PVP", "P. Lista"])).toEqual({
      supplier_code: 0,
      cost: 2,
    });
  });

  it("a bare 'Precio' is a cost only in a supplier's list", () => {
    expect(suggestMapping("articles", ["Código", "Descripción", "Precio"])).toEqual({
      code: 0,
      description: 1,
    });
    expect(suggestMapping("supplier_price_list", ["Código", "Descripción", "Precio"])).toEqual({
      supplier_code: 0,
      description: 1,
      cost: 2,
    });
  });
});

describe("suggestOptions", () => {
  it("reads from the cost header whether costs include VAT", () => {
    expect(costIncludesVatFromHeader("Precio c/IVA")).toBe(true);
    expect(costIncludesVatFromHeader("Costo con IVA")).toBe(true);
    expect(costIncludesVatFromHeader("Precio (IVA incl.)")).toBe(true);
    expect(costIncludesVatFromHeader("Precio final")).toBe(true);
    expect(costIncludesVatFromHeader("Precio s/IVA")).toBe(false);
    expect(costIncludesVatFromHeader("Costo sin IVA")).toBe(false);
    expect(costIncludesVatFromHeader("Neto")).toBe(false);
    expect(costIncludesVatFromHeader("Costo")).toBeNull();
    expect(costIncludesVatFromHeader("P. Lista")).toBeNull();
  });

  it("uses the suggested mapping, or the one given", () => {
    expect(suggestOptions("supplier_price_list", ["Cod", "Precio c/IVA"])).toEqual({
      costsIncludeVat: true,
    });
    expect(suggestOptions("supplier_price_list", ["Cod", "Precio c/IVA", "Precio s/IVA"])).toEqual(
      { costsIncludeVat: false },
    );
    expect(suggestOptions("articles", ["Código", "Descripción", "Costo"])).toEqual({
      costsIncludeVat: null,
    });
    // The user mapped the "final" column by hand.
    expect(
      suggestOptions("articles", ["Código", "Descripción", "Precio final"], {
        code: 0,
        description: 1,
        cost: 2,
      }),
    ).toEqual({ costsIncludeVat: true });
    expect(suggestOptions("customers", ["Razón social"])).toEqual({ costsIncludeVat: null });
  });
});

describe("countKnownHeaders", () => {
  it("counts distinct fields, not cells", () => {
    expect(countKnownHeaders(["Precio", "Precio", "Precio", "Precio"])).toBe(1);
    expect(countKnownHeaders(["Código", "Cód.", "Cod. Art."])).toBe(1);
    expect(countKnownHeaders(["Código", "Descripción", "Precio"])).toBe(3);
    expect(countKnownHeaders(["Vigencia", "Página 1"])).toBe(0);
  });
});