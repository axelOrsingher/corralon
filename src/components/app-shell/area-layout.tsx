import { Suspense } from "react";

import type { Area } from "@/domain/access";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";

/**
 * Layout of an area (`/mostrador`, `/deposito`, `/admin`). The role redirect reads the session
 * (cookie + `connection()`), so it runs INSIDE its own `<Suspense>`: on a client navigation
 * between areas only the segments below `(app)/layout.tsx` re-render, and the shell's boundary
 * does not cover them (DECISIONES 37 and 88). The redirect is not the protection: every page
 * calls `requireArea` itself.
 */
export function AreaLayout({ area, children }: { area: Area; children: React.ReactNode }) {
  return (
    <Suspense fallback={<AreaLoading />}>
      <AreaGuard area={area}>{children}</AreaGuard>
    </Suspense>
  );
}

async function AreaGuard({ area, children }: { area: Area; children: React.ReactNode }) {
  await requireArea(area);
  return children;
}

/** Placeholder while an area page reads the session and the database. */
export function AreaLoading() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-8" aria-busy="true">
      <p role="status" className="text-sm text-muted-foreground">
        {t("auth.loading")}
      </p>
      <div className="h-8 w-64 animate-pulse rounded-lg bg-muted" />
      <div className="h-40 w-full animate-pulse rounded-xl bg-muted/70" />
    </main>
  );
}
