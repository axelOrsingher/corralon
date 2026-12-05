import { describe, expect, it } from "vitest";

import { buildStatementWhatsAppMessage, statementWhatsAppLink } from "../account-whatsapp";

import {
  type PrintableReceipt,
  type PrintableStatement,
  ageText,
  receiptPdfFileName,
  renderReceiptPdf,
  renderStatementPdf,
  statementPdfFileName,
} from "./account";
import { extractPdfText, pdfPageCount } from "./test-support";

const company = {
  legalName: "Corralón Demo S.A.",
  taxId: "30715832469",
  vatCondition: "vat_registered" as const,
  address: "Av. Colón 1234, Tandil",
  grossIncomeNumber: null,
  activityStartDate: null,
};

const customer = {
  name: "Martínez, Juan Pablo",
  docType: "dni" as const,
  docNumber: "30123456",
  vatCondition: "final_consumer" as const,
  address: "Pinto 456",
};

const receipt: PrintableReceipt = {
  company,
  customer,
  number: "0003-00000012",
  date: "2026-11-29",
  total: "1500.00",
  payments: [
    { method: "cash", amount: "1000.00", reference: null },
    { method: "check", amount: "500.00", reference: "Cheque 4455" },
  ],
  applications: [{ label: "Factura B 0003-00000123", date: "2026-11-20", amount: "1210.00" }],
  unapplied: "290.00",
  notes: null,
  voided: false,
  voidReason: null,
};

describe("receipt PDF", () => {
  it("prints the receipt, its means of payment, what it pays and the remainder", async () => {
    const text = extractPdfText(await renderReceiptPdf(receipt));
    expect(text).toContain("RECIBO");
    expect(text).toContain("Nº 0003-00000012");
    expect(text).toContain("Martínez, Juan Pablo");
    expect(text).toContain("Cheque 4455");
    expect(text).toContain("Factura B 0003-00000123");
    expect(text).toContain("$\u00a01.500,00");
    expect(text).toContain("$\u00a0290,00");
    expect(text).toContain("DOCUMENTO NO VÁLIDO COMO FACTURA");
    expect(receiptPdfFileName(receipt.number)).toBe("Recibo-0003-00000012.pdf");
  });

  it("a voided receipt carries the ANULADO mark, the reason and a remainder of 0", async () => {
    const text = extractPdfText(
      await renderReceiptPdf({ ...receipt, voided: true, voidReason: "Cheque rechazado" }),
    );
    expect(text).toContain("ANULADO");
    expect(text).toContain("Cheque rechazado");
    expect(text).toContain("Sin aplicar");
    expect(text).toContain("$\u00a00,00");
    expect(text).not.toContain("$\u00a0290,00");
  });
});

describe("statement PDF", () => {
  const entries = Array.from({ length: 70 }, (_, index) => ({
    date: "2026-11-01",
    description: `Factura B 0003-${String(index + 1).padStart(8, "0")}`,
    voided: false,
    debit: "100.00",
    credit: "0.00",
    balance: (100 * (index + 1) - 50).toFixed(2),
  }));
  const statement: PrintableStatement = {
    company,
    customer,
    issuedOn: "2026-11-29",
    dateFrom: "2026-11-01",
    dateTo: null,
    openingBalance: "-50.00",
    entries,
    totalDebit: "7000.00",
    totalCredit: "0.00",
    closingBalance: "6950.00",
    truncated: false,
    openInvoices: [{ label: "Factura B 0003-00000070", date: "2026-11-01", ageDays: 28, total: "100.00", open: "100.00" }],
    position: { openTotal: "100.00", customerCredit: "0.00", undocumentedDebt: "6850.00" },
  };

  it("prints how the balance splits: open invoices, credit to apply, debt without document", async () => {
    const text = extractPdfText(
      await renderStatementPdf({
        ...statement,
        entries: entries.slice(0, 3),
        position: { openTotal: "100.00", customerCredit: "1210.00", undocumentedDebt: "0.00" },
      }),
    );
    expect(text).toContain("Saldo a favor a aplicar");
    expect(text).toContain("-$\u00a01.210,00");
    const withDebt = extractPdfText(await renderStatementPdf({ ...statement, entries: entries.slice(0, 3) }));
    expect(withDebt).toContain("Deuda sin comprobante (saldo inicial / ajustes)");
    expect(withDebt).toContain("$\u00a06.850,00");
  });

  it("a truncated statement says so and prints the opening balance", async () => {
    const text = extractPdfText(
      await renderStatementPdf({ ...statement, dateFrom: null, truncated: true, entries: entries.slice(0, 5) }),
    );
    expect(text).toContain("Se incluyen los últimos 5 movimientos");
    expect(text).toContain("Saldo anterior");
  });

  it("prints the period, opening balance, running balance and open invoices, over several pages", async () => {
    const bytes = await renderStatementPdf(statement);
    const text = extractPdfText(bytes);
    expect(text).toContain("RESUMEN DE CUENTA");
    expect(text).toContain("Desde el 01/11/2026");
    expect(text).toContain("Saldo anterior");
    expect(text).toContain("-$\u00a050,00");
    expect(text).toContain("$\u00a06.950,00");
    expect(text).toContain("Facturas impagas");
    // The age cell is right-aligned: the extracted text may split the number from the word.
    expect(text).toMatch(/28\s*días/);
    expect(pdfPageCount(bytes)).toBeGreaterThan(1);
    expect(statementPdfFileName(7, "2026-11-29")).toBe("Resumen-de-cuenta-7-2026-11-29.pdf");
  });

  it("an empty period says so", async () => {
    const text = extractPdfText(
      await renderStatementPdf({ ...statement, dateFrom: null, entries: [], openInvoices: [], totalDebit: "0.00", closingBalance: "0.00" }),
    );
    expect(text).toContain("Todos los movimientos");
    expect(text).toContain("No hay movimientos en el período.");
  });

  it("ageText", () => {
    expect([ageText(0), ageText(1), ageText(12)]).toEqual(["de hoy", "1 día", "12 días"]);
  });
});

describe("statement WhatsApp", () => {
  const source = {
    customer: { legalName: "Juan", phone: "0249 15 412-3456" },
    balance: "1234.50",
    date: "2026-11-29",
    pdfPath: "/mostrador/cuenta-corriente/7/resumen.pdf",
  };

  it("builds the message with the balance and the link", () => {
    const link = statementWhatsAppLink(source, { appBaseUrl: "https://corralon.example", companyName: "Corralón Demo" });
    expect(link.ok).toBe(true);
    if (!link.ok) return;
    expect(link.url.startsWith("https://wa.me/5492494123456?text=")).toBe(true);
    expect(link.message).toContain("Saldo pendiente: $\u00a01.234,50.");
    expect(link.message).toContain("https://corralon.example/mostrador/cuenta-corriente/7/resumen.pdf");
    expect(link.message).toContain("Corralón Demo");
  });

  it("says when the customer has credit or no debt, and without base URL there is no link", () => {
    expect(buildStatementWhatsAppMessage({ ...source, balance: "-10.00" }, { pdfUrl: null })).toContain(
      "saldo a favor de $\u00a010,00",
    );
    const settled = buildStatementWhatsAppMessage({ ...source, balance: "0.00" }, { pdfUrl: null });
    expect(settled).toContain("No tenés saldo pendiente.");
    expect(settled).not.toContain("http");
  });

  it("no phone or an invalid one: no link, with the reason", () => {
    expect(statementWhatsAppLink({ ...source, customer: { legalName: "J", phone: null } }, { appBaseUrl: null })).toMatchObject({
      ok: false,
      reason: "no_phone",
    });
    expect(statementWhatsAppLink({ ...source, customer: { legalName: "J", phone: "12" } }, { appBaseUrl: null })).toMatchObject({
      ok: false,
      reason: "invalid_phone",
    });
  });
});
