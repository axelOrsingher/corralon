import type { UserRole } from "./types";

/**
 * Areas of the app. Each one hangs from a URL prefix (URLs are in Spanish because the user
 * sees them, DECISIONES 2) and belongs to one role; the admin can enter every area.
 */
export const AREAS = ["counter", "warehouse", "admin"] as const;
export type Area = (typeof AREAS)[number];

export const AREA_PATHS = {
  counter: "/mostrador",
  warehouse: "/deposito",
  admin: "/admin",
} as const satisfies Record<Area, string>;

/** Areas each role can enter. The first one is the role's home. */
const ROLE_AREAS = {
  admin: ["admin", "counter", "warehouse"],
  counter: ["counter"],
  warehouse: ["warehouse"],
} as const satisfies Record<UserRole, readonly Area[]>;

export const LOGIN_PATH = "/login";

export function areasForRole(role: UserRole): readonly Area[] {
  return ROLE_AREAS[role];
}

/** Where a user lands after login and where they are sent when they hit a forbidden area. */
export function homePathForRole(role: UserRole): string {
  return AREA_PATHS[ROLE_AREAS[role][0]];
}

/**
 * Area a pathname belongs to, or `null` when it is outside every area (`/`, `/login`, 404s).
 * Matches whole segments, case-insensitively: `/admin` and `/Admin/x` are admin,
 * `/administracion` is not.
 */
export function areaOfPath(pathname: string): Area | null {
  const path = pathname.toLowerCase();
  for (const area of AREAS) {
    const prefix = AREA_PATHS[area];
    if (path === prefix || path.startsWith(`${prefix}/`)) return area;
  }
  return null;
}

/**
 * The access rule: a role enters only its own areas (admin: all of them). Paths outside
 * every area are not restricted by role; they still need a session, which the caller checks.
 */
export function canAccess(role: UserRole, pathname: string): boolean {
  const area = areaOfPath(pathname);
  return area === null || canAccessArea(role, area);
}

export function canAccessArea(role: UserRole, area: Area): boolean {
  return (ROLE_AREAS[role] as readonly Area[]).includes(area);
}

export type RouteDecision = { type: "next" } | { type: "redirect"; to: string };

/**
 * What the proxy does with a request: without a session everything but the login goes to the
 * login; with a session the login, `/` and any area the role cannot enter go to the user's
 * own area. Pure, so every branch is tested without a request.
 */
export function decideRoute(user: { role: UserRole } | null, pathname: string): RouteDecision {
  const isLogin = pathname === LOGIN_PATH;
  if (!user) {
    return isLogin ? { type: "next" } : { type: "redirect", to: LOGIN_PATH };
  }
  if (isLogin || pathname === "/" || !canAccess(user.role, pathname)) {
    return { type: "redirect", to: homePathForRole(user.role) };
  }
  return { type: "next" };
}
