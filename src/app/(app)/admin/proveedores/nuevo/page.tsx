import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";

import { SupplierForm } from "../supplier-form";

export default async function NewSupplierPage() {
  await requireArea("admin");

  return (
    <main className="flex w-full max-w-2xl flex-1 flex-col gap-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("suppliers.new")}</h1>
      <SupplierForm />
    </main>
  );
}
