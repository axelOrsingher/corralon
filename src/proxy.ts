import { NextResponse, type NextRequest } from "next/server";

import { decideRoute } from "@/domain/access";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/server/auth/session-token";
import { getSessionSecret } from "@/server/env";

/**
 * First line of route protection: no session -> /login; a role outside its area -> its own
 * area (the rule is `decideRoute`, src/domain/access.ts). It is not the only one: pages and
 * server actions call `requireArea` (src/server/auth/session.ts), because the proxy does not
 * cover server actions by itself.
 */
export async function proxy(request: NextRequest) {
  const user = await verifySessionToken(
    request.cookies.get(SESSION_COOKIE_NAME)?.value,
    getSessionSecret(),
  );
  const decision = decideRoute(user, request.nextUrl.pathname);
  return decision.type === "redirect"
    ? NextResponse.redirect(new URL(decision.to, request.url))
    : NextResponse.next();
}

export const config = {
  // Everything except Next internals and the public files of the installable app (the web app
  // manifest and its icons in public/icons, DECISIONES 90): the browser fetches them without
  // the session cookie. Deliberately not "anything with an extension": a future
  // /mostrador/.../factura.pdf must stay protected. Add public assets here BY NAME (proxy.test.ts).
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico$|manifest\\.webmanifest$|icons/icon-[a-z0-9-]+\\.png$).*)",
  ],
};
