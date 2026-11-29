import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCuit } from "@/domain/tax-id";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getCompanySettings } from "@/server/services/company";

import { MonotaxLetterForm } from "./monotax-letter-form";

function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export default async function AdminSettingsPage() {
  await requireArea("admin");

  const company = await getCompanySettings(getDb());

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("settings.title")}</h1>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.company.title")}</CardTitle>
          <CardDescription>{t("settings.company.readOnly")}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <DataRow label={t("settings.company.legalName")}>{company.legalName}</DataRow>
            <DataRow label={t("settings.company.taxId")}>
              <span className="tabular-nums">{formatCuit(company.taxId)}</span>
            </DataRow>
            <DataRow label={t("settings.company.vatCondition")}>
              {t(`customers.vatConditions.${company.vatCondition}`)}
            </DataRow>
            <DataRow label={t("settings.company.pointOfSale")}>
              <span className="tabular-nums">
                {String(company.arcaPointOfSale).padStart(5, "0")}
              </span>
            </DataRow>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.monotaxLetter.title")}</CardTitle>
          <CardDescription>{t("settings.monotaxLetter.description")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <MonotaxLetterForm current={company.monotaxInvoiceLetter} />
          <p className="text-sm text-muted-foreground">{t("settings.monotaxLetter.scope")}</p>
        </CardContent>
      </Card>
    </main>
  );
}
