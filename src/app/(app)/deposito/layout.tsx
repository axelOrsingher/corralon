import { AreaLayout } from "@/components/app-shell/area-layout";

/**
 * Sends any role other than warehouse (and admin) back to its own area. This is a redirect, not
 * the protection: every page of this area calls `requireArea("warehouse")` itself.
 */
export default function WarehouseLayout({ children }: { children: React.ReactNode }) {
  return <AreaLayout area="warehouse">{children}</AreaLayout>;
}
