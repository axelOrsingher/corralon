import type { Metadata } from "next";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { UserRole } from "@/domain/types";
import { t } from "@/i18n/es";
import { showDemoUsers } from "@/server/env";

import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: `${t("auth.login.title")} · ${t("app.name")}`,
};

/** Users created by `pnpm db:seed`, shown as a hint only when `SHOW_DEMO_USERS=true`. */
const DEMO_PASSWORD = "demo1234";
const DEMO_USERS: readonly { email: string; role: UserRole }[] = [
  { email: "admin@corralon.test", role: "admin" },
  { email: "mostrador@corralon.test", role: "counter" },
  { email: "deposito@corralon.test", role: "warehouse" },
];

export default function LoginPage() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 bg-muted/40 p-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t("app.name")}</h1>
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{t("auth.login.title")}</CardTitle>
          <CardDescription>{t("auth.login.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm />
        </CardContent>
      </Card>
      {showDemoUsers() ? (
        <section className="w-full max-w-sm text-xs text-muted-foreground">
          <h2 className="font-medium">{t("auth.login.demoTitle")}</h2>
          <ul className="mt-1 flex flex-col gap-0.5">
            {DEMO_USERS.map(({ email, role }) => (
              <li key={email} className="flex justify-between gap-2">
                <span className="font-mono">{email}</span>
                <span>{t(`roles.${role}.title`)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1">{t("auth.login.demoPassword", { password: DEMO_PASSWORD })}</p>
        </section>
      ) : null}
    </main>
  );
}
