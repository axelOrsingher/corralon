import Link from "next/link";

import { navSectionForArea } from "@/config/navigation";
import type { Area } from "@/domain/access";
import { t } from "@/i18n/es";

/** Landing page of an area: its title and one big link per screen. */
export function AreaHome({ area }: { area: Area }) {
  const section = navSectionForArea(area);
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(section.titleKey)}</h1>
        <p className="text-muted-foreground">{t(`roles.${area}.description`)}</p>
      </header>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {section.items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              className="flex min-h-16 items-center rounded-xl bg-card px-4 font-medium ring-1 ring-foreground/10 hover:bg-muted"
            >
              {t(item.labelKey)}
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
