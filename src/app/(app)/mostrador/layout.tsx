import { AreaLayout } from "@/components/app-shell/area-layout";

/**
 * Sends any role other than counter (and admin) back to its own area. This is a redirect, not
 * the protection: every page of this area calls `requireArea("counter")` itself.
 */
export default function CounterLayout({ children }: { children: React.ReactNode }) {
  return <AreaLayout area="counter">{children}</AreaLayout>;
}
