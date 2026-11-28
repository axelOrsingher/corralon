import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { type Area, canAccessArea, homePathForRole, LOGIN_PATH } from "@/domain/access";
import { getSessionSecret, isSessionCookieSecure } from "@/server/env";

import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_DURATION_SECONDS,
  verifySessionToken,
  type SessionUser,
} from "./session-token";

export type { SessionUser };

/**
 * The logged-in user, read from the signed session cookie, or `null`.
 * Reads cookies, so under `cacheComponents` any component calling it must render inside
 * `<Suspense>` (DECISIONES 20). Memoized per request.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token, getSessionSecret());
});

/**
 * Any logged-in user; without a session it redirects to the login. Only for code that belongs
 * to no area (the shell, `/`). Everything inside an area uses `requireArea`.
 */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(LOGIN_PATH);
  return user;
}

/**
 * Authorization check. **Every page and every server action of an area calls it first**,
 * before reading or rendering anything: the proxy does not cover server actions by itself,
 * and a guard in a layout does not protect the pages below it (they render in parallel).
 * Without a session it redirects to the login; with a role that cannot enter `area`
 * (`canAccessArea`, the same rule the proxy uses) it redirects to the user's own area.
 *
 *   const user = await requireArea("counter"); // counter or admin
 */
export async function requireArea(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  if (!canAccessArea(user.role, area)) redirect(homePathForRole(user.role));
  return user;
}

/** Only callable from a server action or route handler (it sets a cookie). */
export async function startSession(user: SessionUser): Promise<void> {
  const token = await createSessionToken(user, getSessionSecret());
  (await cookies()).set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSessionCookieSecure(),
    path: "/",
    maxAge: SESSION_DURATION_SECONDS,
  });
}

/** Only callable from a server action or route handler. */
export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE_NAME);
}
