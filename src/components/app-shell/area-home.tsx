import Link from "next/link";

import { navSectionForArea } from "@/config/navigation";
import type { Area } from "@/domain/access";
import { t } from "@/i18n/es";

/**
 * Landing page of an area: its title and one big link per screen. With `lead` (the "Hoy" inbox
 * of the counter and admin, DECISIONES 94) the lead goes first and the links follow as a
 * secondary section.
 */
export function AreaHome({ area, lead }: { area: Area; lead?: React.ReactNode }) {
  const section = navSectionForArea(area);
  const Title = lead === undefined ? "h1" : "h2";
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 md:p-8">
      {lead}
      <div className={lead === undefined ? "flex flex-col gap-6" : "flex flex-col gap-3 border-t pt-6"}>
        <header className="flex flex-col gap-1">
          <Title className={lead === undefined ? "text-2xl font-semibold tracking-tight" : "text-lg font-semibold"}>
            {t(section.titleKey)}
          </Title>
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
      </div>
    </main>
  );
}
