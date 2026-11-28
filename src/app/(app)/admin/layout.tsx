import { requireArea } from "@/server/auth/session";

/**
 * Sends any role other than admin (and admin) back to its own area. This is a redirect, not
 * the protection: a page renders in parallel with its layouts, so every page of this area
 * calls `requireArea("admin")` itself before reading or rendering anything.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireArea("admin");
  return children;
}
