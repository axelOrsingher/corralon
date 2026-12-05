import { AreaLayout } from "@/components/app-shell/area-layout";

/**
 * Sends any role other than admin back to its own area. This is a redirect, not the
 * protection: every page of this area calls `requireArea("admin")` itself.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AreaLayout area="admin">{children}</AreaLayout>;
}
