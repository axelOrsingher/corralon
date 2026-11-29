import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listPriceLists } from "@/server/services/catalog";

import { CustomerForm } from "../customer-form";

export default async function NewCustomerPage() {
  await requireArea("counter");
  const priceLists = await listPriceLists(getDb());

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("customers.new")}</h1>
      <CustomerForm priceLists={priceLists} cancelHref="/mostrador/clientes" />
    </main>
  );
}
