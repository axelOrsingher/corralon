import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { sum } from "@/domain/money";
import { calculateDocumentTotals } from "@/domain/totals";

import { DocumentPdfError } from "./errors";
import { PDF_FONT_FILES, cmapCodePoints, resolvePdfFontPaths, sanitizePdfText } from "./fonts";
import {
  toPrintableDocument,
  type AuthorizedVoucher,
  type PrintableCompanyInput,
  type PrintableSource,
} from "./printable";
import { grossIncomeText, pdfFileName, renderDocumentPdf } from "./render";
import { extractPdfText, pdfFontNames, pdfPageCount } from "./test-support";
import { LONG_WORD_LENGTH, SOFT_HYPHEN, breakAnywhere, hyphenateForPdf } from "./text";

const COMPANY: PrintableCompanyInput = {
  legalName: "Corralón Las Sierras S.A.",
  taxId: "30715832469",
  vatCondition: "vat_registered",
  monotaxInvoiceLetter: "A",
};

type SourceItem = PrintableSource["items"][number];

function item(index: number, quantity: string, unitPrice: string, discountPct = "0", vatRate = "21") {
  return {
    id: index + 1,
    articleId: index + 1,
    articleCode: `ART${String(index + 1).padStart(3, "0")}`,
    description: `Artículo de prueba ${index + 1}`,
    quantity,
    unitId: 1,
    unitCode: "u",
    unitPrice,
    discountPct,
    vatRate,
    subtotal: "0",
    originItemId: null,
  } satisfies SourceItem;
}

const B_CUSTOMER: PrintableSource["customer"] = {
  id: 7,
  legalName: "Martínez, Juan Pablo",
  docType: "dni",
  docNumber: "28456789",
  vatCondition: "final_consumer",
  address: "Pinto 845, Tandil",
  phone: "0249 15 412-3456",
  email: null,
};

const A_CUSTOMER: PrintableSource["customer"] = {
  id: 8,
  legalName: "Constructora Del Valle S.R.L.",
  docType: "cuit",
  docNumber: "30712345671",
  vatCondition: "vat_registered",
  address: null,
  phone: null,
  email: null,
};

/** A document as `getDocument` returns it, with totals computed from the items. */
function source(overrides: Partial<PrintableSource> & { items?: SourceItem[] } = {}): PrintableSource {
  const items = (overrides.items ?? [item(0, "3", "33.33"), item(1, "7", "12.99", "5")]).map(
    (row) => ({ ...row }),
  );
  const totals = calculateDocumentTotals(items);
  items.forEach((row, index) => (row.subtotal = totals.items[index]!.subtotal));
  return {
    type: "invoice",
    letter: "B",
    pointOfSale: 3,
    number: 123,
    date: "2026-11-28",
    status: "authorized",
    netAmount: totals.netAmount,
    vatAmount: totals.vatAmount,
    total: totals.total,
    isStockpile: false,
    notes: null,
    cae: "76123456789012",
    caeDueDate: "2026-12-08",
    customer: B_CUSTOMER,
    vatBreakdown: totals.vatBreakdown,
    origin: null,
    ...overrides,
    items,
  };
}

function decodeQr(url: string): Record<string, unknown> {
  const parsed = new URL(url);
  expect(`${parsed.origin}${parsed.pathname}`).toBe("https://www.afip.gob.ar/fe/qr/");
  const payload = parsed.searchParams.get("p");
  expect(payload).not.toBeNull();
  return JSON.parse(Buffer.from(payload!, "base64").toString("utf8")) as Record<string, unknown>;
}

describe("toPrintableDocument", () => {
  it("puts the ARCA QR URL with the voucher's JSON on an authorized invoice", () => {
    const printable = toPrintableDocument(source(), COMPANY, { arcaMode: "mock" });
    expect(printable.authorization?.cae).toBe("76123456789012");
    expect(decodeQr(printable.authorization!.qrUrl)).toEqual({
      ver: 1,
      fecha: "2026-11-28",
      cuit: 30715832469,
      ptoVta: 3,
      tipoCmp: 6,
      nroCmp: 123,
      importe: 225.51,
      moneda: "PES",
      ctz: 1,
      tipoDocRec: 96,
      nroDocRec: 28456789,
      tipoCodAut: "E",
      codAut: 76123456789012,
    });
  });

  it("identifies a customer without document as 99 / 0 in the QR", () => {
    const printable = toPrintableDocument(
      source({ customer: { ...B_CUSTOMER, docType: null, docNumber: null } }),
      COMPANY,
      { arcaMode: "real" },
    );
    const qr = decodeQr(printable.authorization!.qrUrl);
    expect(qr.tipoDocRec).toBe(99);
    expect(qr.nroDocRec).toBe(0);
    expect(printable.demo).toBe(false);
  });

  it("shows B prices with VAT and line totals that add up exactly to the total", () => {
    const printable = toPrintableDocument(source(), COMPANY, { arcaMode: "mock" });
    expect(printable.priceMode).toBe("vat_included");
    expect(printable.items.map((line) => line.unitPrice)).toEqual(["40.33", "15.72"]);
    expect(printable.items.map((line) => line.amount)).toEqual(["120.99", "104.52"]);
    expect(sum(printable.items.map((line) => line.amount!)).toFixed(2)).toBe(printable.totals!.total);
    expect(printable.totals?.vatAmount).toBe("39.14");
    expect(printable.demo).toBe(true);
    expect(printable.voucherCode).toBe("06");
  });

  it("B line totals add up for many awkward lines", () => {
    const items = Array.from({ length: 40 }, (_, index) =>
      item(index, String((index % 7) + 1), ["33.33", "12.99", "0.05", "1999.99"][index % 4]!, index % 3 === 0 ? "5" : "0", index % 5 === 0 ? "10.5" : "21"),
    );
    const printable = toPrintableDocument(source({ items }), COMPANY, { arcaMode: "mock" });
    expect(sum(printable.items.map((line) => line.amount!)).toFixed(2)).toBe(printable.totals!.total);
  });

  it("shows A prices and subtotals net of VAT, with VAT per rate", () => {
    const printable = toPrintableDocument(
      source({
        letter: "A",
        customer: A_CUSTOMER,
        items: [item(0, "3", "33.33"), item(1, "7", "12.99", "5", "10.5")],
      }),
      COMPANY,
      { arcaMode: "real" },
    );
    expect(printable.priceMode).toBe("net");
    expect(printable.voucherCode).toBe("01");
    expect(printable.items.map((line) => [line.unitPrice, line.amount, line.vatRate])).toEqual([
      ["33.33", "99.99", "21"],
      ["12.99", "86.38", "10.5"],
    ]);
    expect(printable.totals?.vatBreakdown).toEqual([
      { vatRate: "10.5", netAmount: "86.38", vatAmount: "9.07" },
      { vatRate: "21", netAmount: "99.99", vatAmount: "21.00" },
    ]);
    expect(decodeQr(printable.authorization!.qrUrl)).toMatchObject({
      tipoCmp: 1,
      tipoDocRec: 80,
      nroDocRec: 30712345671,
    });
  });

  it("prices a quote as the customer's invoice would be (A net, B with VAT)", () => {
    const quote = { type: "quote" as const, letter: "X" as const, status: "issued" as const, cae: null, caeDueDate: null };
    const forB = toPrintableDocument(source(quote), COMPANY, { arcaMode: "mock" });
    expect(forB.priceMode).toBe("vat_included");
    expect(forB.validityDays).toBe(7);
    expect(forB.authorization).toBeNull();
    expect(forB.demo).toBe(false);
    const forA = toPrintableDocument(source({ ...quote, customer: A_CUSTOMER }), COMPANY, { arcaMode: "mock" });
    expect(forA.priceMode).toBe("net");
    // Monotax customers follow the company setting (DECISIONES 19).
    const monotax = { ...B_CUSTOMER, vatCondition: "monotax" as const };
    expect(toPrintableDocument(source({ ...quote, customer: monotax }), COMPANY, { arcaMode: "mock" }).priceMode).toBe("net");
    expect(
      toPrintableDocument(source({ ...quote, customer: monotax }), { ...COMPANY, monotaxInvoiceLetter: "B" }, { arcaMode: "mock" }).priceMode,
    ).toBe("vat_included");
  });

  it("references the associated invoice on a credit note", () => {
    const printable = toPrintableDocument(
      source({
        type: "credit_note",
        origin: { type: "invoice", letter: "B", pointOfSale: 3, number: 120, date: "2026-11-20", isStockpile: false },
      }),
      COMPANY,
      { arcaMode: "mock" },
    );
    expect(printable.voucherCode).toBe("08");
    expect(printable.associatedDocument).toEqual({
      type: "invoice",
      letter: "B",
      number: "0003-00000120",
      date: "2026-11-20",
    });
    expect(decodeQr(printable.authorization!.qrUrl).tipoCmp).toBe(8);
  });

  it("delivery notes carry no prices, the origin and the stockpile line", () => {
    const printable = toPrintableDocument(
      source({
        type: "delivery_note",
        letter: "X",
        status: "issued",
        cae: null,
        caeDueDate: null,
        origin: { type: "invoice", letter: "B", pointOfSale: 3, number: 120, date: "2026-11-20", isStockpile: true },
      }),
      COMPANY,
      { arcaMode: "mock" },
    );
    expect(printable.priceMode).toBe("none");
    expect(printable.totals).toBeNull();
    expect(printable.items.every((line) => line.unitPrice === undefined && line.amount === undefined)).toBe(true);
    expect(printable.originDocument?.number).toBe("0003-00000120");
    expect(printable.stockpileDelivery).toBe(true);
    expect(printable.voucherCode).toBeNull();
  });

  it.each(["pending_cae", "draft", "voided"] as const)(
    "refuses an invoice that is %s (no CAE, it does not exist for the customer)",
    (status) => {
      const call = () =>
        toPrintableDocument(source({ status, cae: null, caeDueDate: null }), COMPANY, { arcaMode: "mock" });
      expect(call).toThrow(DocumentPdfError);
      try {
        call();
      } catch (error) {
        expect((error as DocumentPdfError).code).toBe("fiscal_not_authorized");
      }
    },
  );

  it("refuses an authorized invoice without its CAE data and unsupported types", () => {
    expect(() =>
      toPrintableDocument(source({ cae: null }), COMPANY, { arcaMode: "mock" }),
    ).toThrow(expect.objectContaining({ code: "missing_authorization" }));
    expect(() =>
      toPrintableDocument(source({ type: "receipt", status: "issued" }), COMPANY, { arcaMode: "mock" }),
    ).toThrow(expect.objectContaining({ code: "unsupported_type" }));
  });

  it("marks a draft delivery note and leaves its number out", () => {
    const printable = toPrintableDocument(
      source({ type: "delivery_note", letter: "X", status: "draft", number: null, cae: null, caeDueDate: null }),
      COMPANY,
      { arcaMode: "mock" },
    );
    expect(printable.draft).toBe(true);
    expect(printable.number).toBeNull();
    expect(pdfFileName(printable)).toBe("Remito-borrador.pdf");
  });
});

describe("pdfFileName", () => {
  it("names the file after type, letter and number", () => {
    expect(pdfFileName({ type: "invoice", letter: "B", number: "0003-00000123" })).toBe(
      "Factura-B-0003-00000123.pdf",
    );
    expect(pdfFileName({ type: "credit_note", letter: "A", number: "0003-00000001" })).toBe(
      "Nota-de-credito-A-0003-00000001.pdf",
    );
    expect(pdfFileName({ type: "quote", letter: "X", number: "0001-00000042" })).toBe(
      "Presupuesto-0001-00000042.pdf",
    );
  });
});

describe("renderDocumentPdf", () => {
  async function render(overrides: Parameters<typeof source>[0], arcaMode: "mock" | "real" = "mock") {
    const bytes = await renderDocumentPdf(toPrintableDocument(source(overrides), COMPANY, { arcaMode }));
    expect(Buffer.from(bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(3000);
    return { bytes, text: extractPdfText(bytes) };
  }

  it("renders a B invoice with total, CAE, customer, transparency line and demo legend", async () => {
    const { bytes, text } = await render({ notes: "Entregar por la mañana." });
    expect(pdfPageCount(bytes)).toBe(1);
    expect(text).toContain("FACTURA");
    expect(text).toContain("COD. 06");
    expect(text).toContain("Nº 0003-00000123");
    expect(text).toContain("Martínez, Juan Pablo");
    expect(text).toContain("$\u00a0225,51");
    expect(text).toContain("76123456789012");
    expect(text).toContain("08/12/2026");
    expect(text).toContain("Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)");
    expect(text).toContain("$\u00a039,14");
    expect(text).toContain("DOCUMENTO NO VÁLIDO COMO FACTURA — DEMO");
    expect(text).toContain("Entregar por la mañana.");
    expect(text).toContain("Página 1 de 1");
  });

  it("prints the sale condition on an invoice (T21)", async () => {
    const { text } = await render({ paymentTerm: "account" });
    expect(text).toContain("Condición de venta");
    expect(text).toContain("Cuenta corriente");
    const quote = await render({ type: "quote", letter: "X", status: "issued", cae: null, caeDueDate: null, paymentTerm: null });
    expect(quote.text).not.toContain("Condición de venta");
  });

  it("renders an A invoice with net, VAT per rate and no demo legend in real mode", async () => {
    const { text } = await render({ letter: "A", customer: A_CUSTOMER }, "real");
    expect(text).toContain("COD. 01");
    expect(text).toContain("Importe neto gravado");
    expect(text).toContain("IVA 21 %");
    expect(text).toContain("30-71234567-1");
    expect(text).not.toContain("DEMO");
    expect(text).not.toContain("Transparencia");
  });

  it("renders a credit note with its associated invoice", async () => {
    const { text } = await render({
      type: "credit_note",
      origin: { type: "invoice", letter: "B", pointOfSale: 3, number: 120, date: "2026-11-20", isStockpile: false },
    });
    expect(text).toContain("NOTA DE CRÉDITO");
    expect(text).toContain("COD. 08");
    expect(text).toContain("Comprobante asociado: Factura B 0003-00000120 del 20/11/2026");
  });

  it("renders a delivery note without prices and with the receiver's signature lines", async () => {
    const { text } = await render({
      type: "delivery_note",
      letter: "X",
      status: "issued",
      cae: null,
      caeDueDate: null,
      origin: { type: "invoice", letter: "B", pointOfSale: 3, number: 120, date: "2026-11-20", isStockpile: true },
    });
    expect(text).toContain("REMITO");
    expect(text).toContain("DOCUMENTO NO VÁLIDO COMO FACTURA");
    expect(text).toContain("Entrega a cuenta de acopio");
    expect(text).toContain("Aclaración");
    expect(text).not.toContain("$");
    expect(text).not.toContain("33,33");
  });

  it("renders a quote with its validity", async () => {
    const { text } = await render({ type: "quote", letter: "X", status: "issued", cae: null, caeDueDate: null });
    expect(text).toContain("PRESUPUESTO");
    expect(text).toContain("Precios válidos por 7 días, sujetos a modificación.");
    expect(text).toContain("DOCUMENTO NO VÁLIDO COMO FACTURA");
    expect(text).toContain("$\u00a0225,51");
  });

  it("spreads 60 items over several pages, with the totals and CAE at the end", async () => {
    const items = Array.from({ length: 60 }, (_, index) => item(index, "2", "1500.50"));
    const { bytes, text } = await render({ items });
    const pages = pdfPageCount(bytes);
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(text).toContain(`Página ${pages} de ${pages}`);
    expect(text).toContain("ART060");
    expect(text.lastIndexOf("76123456789012")).toBeGreaterThan(text.lastIndexOf("ART060"));
  });
});

describe("toPrintableDocument with the authorized voucher", () => {
  const voucher: AuthorizedVoucher = {
    voucherType: 6,
    pointOfSale: 3,
    number: 123,
    issueDate: "2026-11-28",
    customer: { docType: 96, docNumber: "28456789", vatConditionId: 5 },
    amounts: {
      netTaxed: "186.37",
      nonTaxed: "0.00",
      exempt: "0.00",
      vat: "39.14",
      otherTaxes: "0.00",
      total: "225.51",
    },
  };

  it("takes the QR and the fiscal identity from the voucher, name and address from the customer", () => {
    const changed = {
      ...B_CUSTOMER,
      docType: "cuit" as const,
      docNumber: "30712345671",
      vatCondition: "vat_registered" as const,
      address: "Nueva 123",
    };
    const printable = toPrintableDocument(source({ customer: changed }), COMPANY, {
      demo: false,
      authorizedVoucher: voucher,
    });
    expect(printable.customer).toEqual({
      name: "Martínez, Juan Pablo",
      docType: "dni",
      docNumber: "28456789",
      vatCondition: "final_consumer",
      address: "Nueva 123",
    });
    expect(decodeQr(printable.authorization!.qrUrl)).toMatchObject({
      tipoDocRec: 96,
      nroDocRec: 28456789,
      importe: 225.51,
    });
  });

  it("prints a voucher without document as unidentified", () => {
    const printable = toPrintableDocument(source(), COMPANY, {
      authorizedVoucher: { ...voucher, customer: { docType: 99, docNumber: "0", vatConditionId: 5 } },
    });
    expect(printable.customer).toMatchObject({ docType: null, docNumber: null });
    expect(decodeQr(printable.authorization!.qrUrl)).toMatchObject({ tipoDocRec: 99, nroDocRec: 0 });
  });

  it("ignores the voucher on non-fiscal documents and takes demo from the option", () => {
    const quote = toPrintableDocument(
      source({ type: "quote", letter: "X", status: "issued", cae: null, caeDueDate: null }),
      COMPANY,
      { demo: true, authorizedVoucher: voucher },
    );
    expect(quote.demo).toBe(false);
    expect(toPrintableDocument(source(), COMPANY, { demo: true, arcaMode: "real" }).demo).toBe(true);
    expect(toPrintableDocument(source(), COMPANY, { demo: false, arcaMode: "mock" }).demo).toBe(false);
  });
});

describe("grossIncomeText", () => {
  it("formats a CUIT like a CUIT and leaves other numbers as typed", () => {
    expect(grossIncomeText("30715832468")).toBe("30-71583246-8");
    expect(grossIncomeText("30-71583246-8")).toBe("30-71583246-8");
    expect(grossIncomeText(" 901-123456-7 ")).toBe("901-123456-7");
    // 11 digits that are not a valid CUIT stay as typed.
    expect(grossIncomeText("12345678901")).toBe("12345678901");
  });
});

describe("hyphenateForPdf / breakAnywhere", () => {
  it("never splits a normal word, splits long ones anywhere without a dash", () => {
    expect(hyphenateForPdf("impermeabilizante")).toEqual([
      { string: "impermeabilizante", hyphen: null },
    ]);
    const parts = hyphenateForPdf("A".repeat(LONG_WORD_LENGTH + 1));
    expect(parts).toHaveLength(LONG_WORD_LENGTH + 1);
    expect(parts.every((part) => part.hyphen === null && part.string === "A")).toBe(true);
  });

  it("breaks a long compound after its dashes before splitting characters", () => {
    expect(hyphenateForPdf("Fernández-Kovačević").map((part) => part.string)).toEqual([
      "Fernández-",
      "Kovačević",
    ]);
    const parts = hyphenateForPdf(`AB-${"C".repeat(LONG_WORD_LENGTH + 1)}`).map((part) => part.string);
    expect(parts[0]).toBe("AB-");
    expect(parts.slice(1).join("")).toBe("C".repeat(LONG_WORD_LENGTH + 1));
    expect(parts).toHaveLength(LONG_WORD_LENGTH + 2);
  });

  it("breaks at the soft hyphens breakAnywhere puts between characters", () => {
    expect(breakAnywhere("AB C")).toBe(`A${SOFT_HYPHEN}B C`);
    expect(hyphenateForPdf(breakAnywhere("ABC"))).toEqual([
      { string: "A", hyphen: null },
      { string: "B", hyphen: null },
      { string: "C", hyphen: null },
    ]);
  });
});

describe("fonts", () => {
  it("finds the embedded font files where the renderer looks for them", () => {
    const paths = resolvePdfFontPaths();
    expect(paths.regular.endsWith(PDF_FONT_FILES.regular)).toBe(true);
    expect(existsSync(paths.bold)).toBe(true);
    const covered = cmapCodePoints(readFileSync(paths.regular));
    for (const char of "AzñÑáéíóúüčćłŁšžőű€—²³ЖΩ") {
      expect(covered.has(char.codePointAt(0)!)).toBe(true);
    }
    expect(covered.has(0x1f600)).toBe(false);
  });

  it("replaces what the font lacks with one ? per character and keeps the rest", () => {
    expect(sanitizePdfText("Kovačević, Łukasz — Ñandú")).toBe("Kovačević, Łukasz — Ñandú");
    expect(sanitizePdfText("Obra 👍🏽 lista 😀")).toBe("Obra ? lista ?");
    expect(sanitizePdfText("中文")).toBe("??");
    // Decomposed accents are composed, tabs become spaces, control characters go.
    expect(sanitizePdfText("Kovac\u030Cevic\u0301\tA\u0007B\nC")).toBe("Kovačević AB\nC");
  });
});

describe("renderDocumentPdf with hostile texts", () => {
  /** Samples to look at by hand (only when the folder exists). */
  const SAMPLES =
    "C:/Users/orsin/AppData/Local/Temp/claude/fd1faaa00f808c22/525264fd-1618-409f-805f-ba047621ca44/scratchpad/pdf2";

  async function renderSample(name: string, data: Parameters<typeof renderDocumentPdf>[0]) {
    const bytes = await renderDocumentPdf(data);
    if (existsSync(SAMPLES)) writeFileSync(`${SAMPLES}/${name}.pdf`, bytes);
    return { bytes, text: extractPdfText(bytes) };
  }

  it("prints names outside Latin-1 with the embedded font", async () => {
    const { bytes, text } = await renderSample(
      "names",
      toPrintableDocument(
        source({
          customer: { ...B_CUSTOMER, legalName: "Kovačević, Łukasz (Ñandú) — Straße Ελλάδα Жуков 😀" },
        }),
        { ...COMPANY, grossIncomeNumber: "30715832468" },
        { demo: true },
      ),
    );
    expect(pdfFontNames(bytes)).toEqual(["NotoSans-Bold", "NotoSans-Regular"]);
    expect(text.replace(/\n/g, "")).toContain("Kovačević, Łukasz (Ñandú) — Straße Ελλάδα Жуков ?");
    expect(text).toContain("30-71583246-8");
    expect(text).not.toContain("\ufffd");
  });

  it("wraps a long code, a long word, a 300-character name and long notes inside the page", async () => {
    const code = "CODIGO-DE-ARTICULO-MUY-LARGO-1234567890";
    const word = "Superimpermeabilizantehidrofugoconcentrado";
    const name = Array.from({ length: 30 }, (_, index) => `Nombre${index}`)
      .join(" ")
      .padEnd(300, "x");
    const notes = `${"Entregar en obra sin falta. ".repeat(20)}${"N".repeat(120)}`;
    const items = [
      { ...item(0, "3", "33.33"), articleCode: code, description: `Bolsa de ${word} de 25 kg` },
      item(1, "7", "12.99"),
    ];
    const { bytes, text } = await renderSample(
      "hostile",
      toPrintableDocument(source({ items, notes, customer: { ...B_CUSTOMER, legalName: name } }), COMPANY, {
        demo: false,
      }),
    );
    expect(pdfPageCount(bytes)).toBe(1);
    const joined = text.replace(/\n/g, "");
    expect(joined).toContain(code);
    expect(joined).toContain(word);
    expect(joined).toContain(name);
    expect(joined).toContain("N".repeat(120));
    expect(text).toContain("Página 1 de 1");
  });

  it("breaks a 300-character name without spaces inside its block", async () => {
    const name = "Z".repeat(300);
    const { bytes, text } = await renderSample(
      "unbroken-name",
      toPrintableDocument(source({ customer: { ...B_CUSTOMER, legalName: name } }), COMPANY, {
        demo: false,
      }),
    );
    expect(pdfPageCount(bytes)).toBe(1);
    expect(text.replace(/\n/g, "")).toContain(name);
    // Several lines, each narrower than the customer column (half the page).
    const lines = text.split("\n").filter((line) => /^Z+$/.test(line));
    expect(lines.length).toBeGreaterThan(3);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(60);
  });

  it("wraps a 40-character code over several lines of its column", async () => {
    const code = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCD";
    const { text } = await renderSample(
      "long-code",
      toPrintableDocument(source({ items: [{ ...item(0, "1", "10"), articleCode: code }] }), COMPANY, {
        demo: false,
      }),
    );
    const pieces = text
      .split("\n")
      .filter((line) => line.length > 3 && /^[A-Z0-9]+$/.test(line) && code.includes(line));
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    expect(pieces.join("")).toBe(code);
    expect(Math.max(...pieces.map((line) => line.length))).toBeLessThanOrEqual(14);
  });

  it("keeps a long company name inside the header and on one footer line", async () => {
    const legalName =
      "Corralón y Materiales de Construcción Hermanos Fernández-Kovačević Sociedad de Responsabilidad Limitada Sucursal Tandil Centro";
    const { bytes, text } = await renderSample(
      "long-company",
      toPrintableDocument(source(), { ...COMPANY, legalName, address: "Av. Juan B. Justo 1450, Tandil" }, { demo: false }),
    );
    expect(pdfPageCount(bytes)).toBe(1);
    // The footer starts with the document (never cut) and ends with an ellipsis on one line.
    const footer = text.split("\n").find((line) => line.startsWith("Factura B 0003-00000123 · "));
    expect(footer).toBeDefined();
    expect(footer!.endsWith("…")).toBe(true);
    expect(text.replace(/\n/g, "")).toContain(legalName);
  });

  it("spreads many items with long descriptions over pages without losing any", async () => {
    const items = Array.from({ length: 45 }, (_, index) => ({
      ...item(index, "2", "1500.50"),
      description: `Artículo ${index + 1} ${"descripción larga ".repeat(6)}`,
    }));
    const { bytes, text } = await renderSample(
      "many",
      toPrintableDocument(source({ items }), COMPANY, { demo: false }),
    );
    const pages = pdfPageCount(bytes);
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(text).toContain(`Página ${pages} de ${pages}`);
    expect(text).toContain("ART045");
  });
});
