import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";

import {
  createSessionToken,
  SESSION_DURATION_SECONDS,
  verifySessionToken,
  type SessionUser,
} from "./session-token";

const SECRET = "test-secret-test-secret-test-secret-1234";
const user: SessionUser = { id: 7, name: "Ana Pérez", role: "counter" };
const now = new Date("2026-03-02T11:00:00Z");

function secondsLater(seconds: number): Date {
  return new Date(now.getTime() + seconds * 1000);
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

describe("session token", () => {
  it("round-trips id, name and role", async () => {
    const token = await createSessionToken(user, SECRET, now);
    expect(await verifySessionToken(token, SECRET, now)).toEqual(user);
  });

  it("is valid until just before 12 hours and expired after", async () => {
    const token = await createSessionToken(user, SECRET, now);
    expect(
      await verifySessionToken(token, SECRET, secondsLater(SESSION_DURATION_SECONDS - 60)),
    ).toEqual(user);
    expect(
      await verifySessionToken(token, SECRET, secondsLater(SESSION_DURATION_SECONDS + 60)),
    ).toBeNull();
  });

  it("rejects a token signed with another secret", async () => {
    const token = await createSessionToken(user, "another-secret-another-secret-another-1", now);
    expect(await verifySessionToken(token, SECRET, now)).toBeNull();
  });

  it("rejects a token whose payload was changed", async () => {
    const token = await createSessionToken(user, SECRET, now);
    const [header, , signature] = token.split(".");
    const forged = encode({ sub: "7", name: "Ana Pérez", role: "admin", exp: 9999999999 });
    expect(await verifySessionToken(`${header}.${forged}.${signature}`, SECRET, now)).toBeNull();
  });

  it("rejects an unsigned token (alg none)", async () => {
    const token = `${encode({ alg: "none" })}.${encode({ sub: "7", name: "Ana", role: "admin", exp: 9999999999 })}.`;
    expect(await verifySessionToken(token, SECRET, now)).toBeNull();
  });

  it("rejects a correctly signed token with an unknown role or without expiry", async () => {
    const key = new TextEncoder().encode(SECRET);
    const unknownRole = await new SignJWT({ name: "Ana", role: "owner" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("7")
      .setExpirationTime("1h")
      .sign(key);
    const withoutExpiry = await new SignJWT({ name: "Ana", role: "admin" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("7")
      .sign(key);
    expect(await verifySessionToken(unknownRole, SECRET)).toBeNull();
    expect(await verifySessionToken(withoutExpiry, SECRET)).toBeNull();
  });

  it("rejects missing or garbage tokens", async () => {
    expect(await verifySessionToken(undefined, SECRET)).toBeNull();
    expect(await verifySessionToken("", SECRET)).toBeNull();
    expect(await verifySessionToken("not.a.token", SECRET)).toBeNull();
  });
});
