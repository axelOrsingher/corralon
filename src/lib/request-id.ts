import { z } from "zod";

// Idempotency key of a screen's submit (`clientRequestId`), shared by the counter and the
// warehouse: the screen mints it once per request and resends it on a retry; the service
// returns the document saved for it instead of a second one (DECISIONES 75, 77, 79).

/** A random id; `getRandomValues` also works over plain http on the LAN (no `randomUUID`). */
export function newRequestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** `clientRequestId` as the screens send it (the server may prefix it, so it stays short). */
export const clientRequestIdSchema = z.string().trim().min(8).max(120);
