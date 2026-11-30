import { describe, expect, it } from "vitest";

import { buildWhatsAppLink, normalizeArgentinePhone } from "./whatsapp";

describe("normalizeArgentinePhone", () => {
  it.each([
    // Tandil mobile, with the trunk 0 and the 15, written in different ways.
    ["0249 15 412-3456", "5492494123456"],
    ["(0249) 15-412-3456", "5492494123456"],
    ["249 15 4123456", "5492494123456"],
    ["02494123456", "5492494123456"],
    // Tandil landlines: assumed to have WhatsApp too.
    ["(0249) 442-6130", "5492494426130"],
    ["0249 442-6130", "5492494426130"],
    // Without area code: Tandil is assumed.
    ["442-6130", "5492494426130"],
    ["15 412-3456", "5492494123456"],
    // Already international.
    ["+54 9 249 412-3456", "5492494123456"],
    ["+549 249 4123456", "5492494123456"],
    ["5492494123456", "5492494123456"],
    ["+54 249 15 412 3456", "5492494123456"],
    ["+54 9 249 15 412 3456", "5492494123456"],
    ["0054 9 249 412 3456", "5492494123456"],
    // Other areas: Buenos Aires (2 digits) and a 4-digit area code.
    ["011 15 5555-1234", "5491155551234"],
    ["(011) 4555-0142", "5491145550142"],
    ["02983 15 45-6789", "5492983456789"],
    ["0223 555-0187", "5492235550187"],
    // Another country: kept as written.
    ["+598 99 123 456", "59899123456"],
    ["+1 212 555 0142", "12125550142"],
    ["+44 7911 123456", "447911123456"],
    ["+34 612 345 678", "34612345678"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeArgentinePhone(input)).toEqual({ ok: true, number: expected });
  });

  it.each([null, undefined, "", "   "])("rejects a blank value (%s) as empty", (input) => {
    expect(normalizeArgentinePhone(input)).toEqual({ ok: false, reason: "empty" });
  });

  it.each([
    "llamar a la obra",
    "0249-ABC-1234",
    "123",
    "0249 412",
    "0249 412 34567 89",
    "0800 333 1234 5",
    "+54 0",
    "+1 2",
    "4123456789012345",
    // A mobile without its area code: no area code starts with 15, so it cannot be guessed.
    "15 5555-1234",
    "15-5555-1234",
    "1555551234",
    "+54 15 5555 1234",
    // Local numbers of a length Tandil does not have.
    "15 41-2345",
    "41-2345",
    // A "+" in front of an Argentine number is not another country.
    "+0249 15 412-3456",
    "+249 15 412 3456",
    "+11 5555 1234",
    "+249 412 3456",
    "+0598 99 123 456",
  ])("rejects %s as invalid", (input) => {
    expect(normalizeArgentinePhone(input)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("buildWhatsAppLink", () => {
  it("builds a wa.me link with the message percent-encoded (accents, $, line breaks)", () => {
    const message = "¡Hola, Martínez!\nTotal: $ 1.234,56 & más\nhttps://app.example.com/documentos/7/pdf";
    const link = buildWhatsAppLink({ phone: "0249 15 412-3456", message });
    expect(link.ok).toBe(true);
    if (!link.ok) return;
    const url = new URL(link.url);
    expect(url.origin + url.pathname).toBe("https://wa.me/5492494123456");
    expect(url.searchParams.get("text")).toBe(message);
    // Nothing of the message travels unencoded.
    expect(link.url).not.toMatch(/[\s¡í&$]/);
    expect(link.url).toContain("%0A");
    expect(link.url).toContain("%C3%AD");
  });

  it("leaves the text parameter out for an empty message", () => {
    expect(buildWhatsAppLink({ phone: "2494123456", message: "" })).toEqual({
      ok: true,
      url: "https://wa.me/5492494123456",
    });
  });

  it("passes the phone error through", () => {
    expect(buildWhatsAppLink({ phone: null, message: "x" })).toEqual({ ok: false, reason: "empty" });
    expect(buildWhatsAppLink({ phone: "abc", message: "x" })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});
