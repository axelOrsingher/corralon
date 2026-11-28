import { Suspense } from "react";

import { AppShell } from "@/components/app-shell/app-shell";
import { navSectionsForRole } from "@/config/navigation";
import { t } from "@/i18n/es";
import { requireUser } from "@/server/auth/session";

/**
 * Shell of every authenticated screen. The session is read from a cookie, so the whole shell
 * renders inside `<Suspense>` (cacheComponents, DECISIONES 20); pages below it can read
 * cookies and the database without adding their own boundary. The shell is not what protects
 * a page: each page calls `requireArea` itself.
 */
export default function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <AuthenticatedShell>{children}</AuthenticatedShell>
    </Suspense>
  );
}

async function AuthenticatedShell({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return (
    <AppShell user={user} sections={navSectionsForRole(user.role)}>
      {children}
    </AppShell>
  );
}

function ShellFallback() {
  return (
    <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
      {t("auth.loading")}
    </div>
  );
}
