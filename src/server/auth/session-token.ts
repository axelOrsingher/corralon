import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

import { USER_ROLES, type UserRole } from "@/domain/types";

/** What the session cookie carries about the logged-in user. Nothing here is secret. */
export type SessionUser = {
  id: number;
  name: string;
  role: UserRole;
};

export const SESSION_COOKIE_NAME = "corralon_session";

/** A session lasts one long working day; after that the user logs in again. */
export const SESSION_DURATION_SECONDS = 12 * 60 * 60;

const ALGORITHM = "HS256";

const payloadSchema = z.object({
  sub: z.string().regex(/^[1-9]\d*$/),
  name: z.string(),
  role: z.enum(USER_ROLES),
});

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/**
 * Signs a session token (JWT, HS256). `now` is injectable for tests.
 * Kept free of `next/headers` so the proxy and the tests can use it.
 */
export async function createSessionToken(
  user: SessionUser,
  secret: string,
  now: Date = new Date(),
): Promise<string> {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ name: user.name, role: user.role })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(String(user.id))
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + SESSION_DURATION_SECONDS)
    .sign(key(secret));
}

/**
 * Returns the user of a valid token, or `null` when the token is missing, expired, signed
 * with another secret or algorithm, tampered with, or does not have the expected shape.
 */
export async function verifySessionToken(
  token: string | undefined,
  secret: string,
  now: Date = new Date(),
): Promise<SessionUser | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: [ALGORITHM],
      currentDate: now,
      requiredClaims: ["exp", "sub"],
    });
    const parsed = payloadSchema.safeParse(payload);
    if (!parsed.success) return null;
    return { id: Number(parsed.data.sub), name: parsed.data.name, role: parsed.data.role };
  } catch {
    return null;
  }
}
