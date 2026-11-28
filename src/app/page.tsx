import Link from "next/link";

import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { t } from "@/i18n/es";

const sections = [
  { href: "/mostrador", role: "counter" },
  { href: "/deposito", role: "warehouse" },
  { href: "/admin", role: "admin" },
] as const;

export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          {t("app.name")}
        </h1>
        <p className="text-muted-foreground">{t("home.subtitle")}</p>
      </header>
      <ul className="grid gap-4 sm:grid-cols-3">
        {sections.map(({ href, role }) => (
          <li key={href}>
            <Card className="h-full">
              <CardHeader>
                <CardTitle>{t(`roles.${role}.title`)}</CardTitle>
                <CardDescription>
                  {t(`roles.${role}.description`)}
                </CardDescription>
              </CardHeader>
              <CardFooter>
                <Link
                  href={href}
                  className="text-primary underline underline-offset-4"
                >
                  {t("home.enter")}
                </Link>
              </CardFooter>
            </Card>
          </li>
        ))}
      </ul>
    </main>
  );
}
