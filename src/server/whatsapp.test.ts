import { afterEach, describe, expect, it, vi } from "vitest";

import { getAppBaseUrl } from "./env";
import {
  buildDocumentWhatsAppMessage,
  documentWhatsAppLink,
  type WhatsAppSource,
} from "./whatsapp";

// `server-only` throws outside a React Server Components bundle; under Vitest it is a no-op.
vi.mock("server-only", () => ({}));

const INVOICE: WhatsAppSource = {
  id: 42,
  type: "invoice",
  letter: "B",
  pointOfSale: 3,
  number: 123,
  status: "authorized",
  total: "225.51",
  date: "2026-11-30",
  customer: { legalName: "Martínez, Juan Pablo", phone: "0249 15 412-3456" },
};

function textOf(url: string): string {
  return new URL(url).searchParams.get("text") ?? "";
}

describe("buildDocumentWhatsAppMessage", () => {
  it("greets the customer and names the document, total and PDF link", () => {
    expect(
      buildDocumentWhatsAppMessage(INVOICE, {
        pdfUrl: "https://app.example.com/documentos/42/pdf",
        companyName: "Corralón Las Sierras S.A.",
      }),
    ).toBe(
      [
        "¡Hola, Martínez, Juan Pablo!",
        "Te enviamos la factura B 0003-00000123 por un total de $\u00a0225,51.",
        "Podés verlo acá: https://app.example.com/documentos/42/pdf",
        "Saludos,",
        "Corralón Las Sierras S.A.",
      ].join("\n"),
    );
  });

  it("without a PDF link it informs instead of 'sending' (T21)", () => {
    const message = buildDocumentWhatsAppMessage(INVOICE, { pdfUrl: null });
    expect(message).not.toContain("Te enviamos");
    expect(message).toContain("Te informamos que emitimos la factura B 0003-00000123 del 30/11/2026 por un total de $ 225,51.");
    expect(message).toContain("pedilo en el mostrador");
  });

  it("has a text per document type", () => {
    const quote = buildDocumentWhatsAppMessage(
      { ...INVOICE, type: "quote", letter: "X", status: "issued" },
      { pdfUrl: null },
    );
    expect(quote).toContain("el presupuesto 0003-00000123 del 30/11/2026 por un total de $\u00a0225,51");
    expect(quote).toContain("válidos por 7 días");
    expect(quote).not.toContain("Podés verlo");

    const deliveryNote = buildDocumentWhatsAppMessage(
      { ...INVOICE, type: "delivery_note", letter: "X", status: "issued" },
      { pdfUrl: null },
    );
    expect(deliveryNote).toContain("el remito 0003-00000123");
    expect(deliveryNote).not.toContain("$");

    expect(
      buildDocumentWhatsAppMessage({ ...INVOICE, type: "credit_note" }, { pdfUrl: null }),
    ).toContain("la nota de crédito B 0003-00000123");
  });
});

describe("documentWhatsAppLink", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("links to the customer's normalized phone with the encoded message", () => {
    const link = documentWhatsAppLink(INVOICE, { appBaseUrl: "https://app.example.com/" });
    expect(link.ok).toBe(true);
    if (!link.ok) return;
    expect(link.url.startsWith("https://wa.me/5492494123456?text=")).toBe(true);
    expect(textOf(link.url)).toBe(link.message);
    expect(link.message).toContain("https://app.example.com/documentos/42/pdf");
  });

  it("reads APP_BASE_URL by default and leaves the link out without it", () => {
    vi.stubEnv("APP_BASE_URL", "http://192.168.0.10:3000");
    const withEnv = documentWhatsAppLink(INVOICE);
    expect(withEnv.ok && withEnv.message).toContain("http://192.168.0.10:3000/documentos/42/pdf");

    vi.stubEnv("APP_BASE_URL", "");
    const without = documentWhatsAppLink(INVOICE);
    expect(without.ok && without.message).not.toContain("/documentos/");
  });

  it("keeps origin and path of APP_BASE_URL, without query, hash or trailing slashes", () => {
    vi.stubEnv("APP_BASE_URL", " https://corralon.example.com/app/?utm=x#top ");
    expect(getAppBaseUrl()).toBe("https://corralon.example.com/app");
    vi.stubEnv("APP_BASE_URL", "http://192.168.0.10:3000/");
    expect(getAppBaseUrl()).toBe("http://192.168.0.10:3000");
    vi.stubEnv("APP_BASE_URL", "https://corralon.example.com?x=1");
    expect(getAppBaseUrl()).toBe("https://corralon.example.com");
    vi.stubEnv("APP_BASE_URL", "ftp://corralon.example.com");
    expect(getAppBaseUrl()).toBeNull();
    vi.stubEnv("APP_BASE_URL", "not a url");
    expect(getAppBaseUrl()).toBeNull();
    vi.stubEnv("APP_BASE_URL", "https://corralon.example.com/app?x=1");
    const link = documentWhatsAppLink(INVOICE);
    expect(link.ok && link.message).toContain("https://corralon.example.com/app/documentos/42/pdf");
    expect(link.ok && link.message).not.toContain("x=1");
  });

  it("explains why there is no link", () => {
    expect(documentWhatsAppLink({ ...INVOICE, customer: { ...INVOICE.customer, phone: null } }, { appBaseUrl: null })).toMatchObject({
      ok: false,
      reason: "no_phone",
    });
    const invalid = documentWhatsAppLink(
      { ...INVOICE, customer: { ...INVOICE.customer, phone: "pedir a la obra" } },
      { appBaseUrl: null },
    );
    expect(invalid).toMatchObject({ ok: false, reason: "invalid_phone" });
    expect(!invalid.ok && invalid.text).toContain("pedir a la obra");
    // An invoice without CAE does not exist for the customer; a draft is not sent either.
    expect(documentWhatsAppLink({ ...INVOICE, status: "pending_cae" }, { appBaseUrl: null })).toMatchObject({
      ok: false,
      reason: "not_shareable",
    });
    expect(
      documentWhatsAppLink({ ...INVOICE, type: "quote", letter: "X", status: "draft" }, { appBaseUrl: null }),
    ).toMatchObject({ ok: false, reason: "not_shareable" });
  });
});
