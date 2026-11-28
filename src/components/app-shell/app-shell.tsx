"use client";

import { LogOutIcon, MenuIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { logout } from "@/app/(app)/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isNavItemActive, type NavSection } from "@/config/navigation";
import { homePathForRole } from "@/domain/access";
import type { UserRole } from "@/domain/types";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

type ShellUser = { name: string; role: UserRole };

/**
 * Frame of the authenticated app: a fixed sidebar from `md` up, and a top bar with a
 * collapsible menu below that (the warehouse uses it on a 380 px phone).
 */
export function AppShell({
  user,
  sections,
  children,
}: {
  user: ShellUser;
  sections: readonly NavSection[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between gap-2 border-b bg-sidebar px-3 md:hidden">
        <Link href={homePathForRole(user.role)} className="font-semibold" onClick={closeMenu}>
          {t("app.name")}
        </Link>
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label={menuOpen ? t("nav.close") : t("nav.open")}
          aria-expanded={menuOpen}
          aria-controls="app-sidebar"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <XIcon /> : <MenuIcon />}
        </Button>
      </header>

      <aside
        id="app-sidebar"
        className={cn(
          "z-10 shrink-0 flex-col bg-sidebar text-sidebar-foreground md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:border-r",
          menuOpen ? "fixed inset-x-0 top-12 bottom-0 flex md:inset-auto md:top-0" : "hidden",
        )}
      >
        <Link
          href={homePathForRole(user.role)}
          className="hidden h-14 shrink-0 items-center px-4 text-lg font-semibold md:flex"
        >
          {t("app.name")}
        </Link>

        <nav aria-label={t("nav.label")} className="flex flex-1 flex-col gap-4 overflow-y-auto p-3">
          {sections.map((section) => (
            <div key={section.area} className="flex flex-col gap-1">
              <Link
                href={section.href}
                onClick={closeMenu}
                aria-current={pathname === section.href ? "page" : undefined}
                className={cn(
                  "rounded-md px-2 py-1 text-xs font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground",
                  pathname === section.href && "text-foreground",
                )}
              >
                {t(section.titleKey)}
              </Link>
              <ul className="flex flex-col gap-0.5">
                {section.items.map((item) => {
                  const active = isNavItemActive(item.href, pathname);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={closeMenu}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex min-h-10 items-center rounded-md px-2 text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground md:min-h-8",
                          active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
                        )}
                      >
                        {t(item.labelKey)}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t p-3">
          <div className="flex min-w-0 flex-col items-start gap-1">
            <span className="max-w-full truncate text-sm font-medium">{user.name}</span>
            <Badge variant="secondary">{t(`roles.${user.role}.title`)}</Badge>
          </div>
          <form action={logout}>
            <Button type="submit" variant="outline" size="sm" className="h-9 md:h-7">
              <LogOutIcon />
              {t("auth.logout")}
            </Button>
          </form>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
