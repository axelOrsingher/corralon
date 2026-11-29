import Link from "next/link";

import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listCategories, listPriceLists, listSupplierOptions } from "@/server/services/catalog";

import { BulkIncreaseForm } from "./bulk-increase-form";

export default async function BulkIncreasePage() {
  await requireArea("admin");

  const db = getDb();
  const [categories, suppliers, lists] = await Promise.all([
    listCategories(db),
    listSupplierOptions(db),
    listPriceLists(db),
  ]);

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href="/admin/articulos"
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("articles.back")}
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("prices.bulk.title")}</h1>
        <p className="text-muted-foreground">{t("prices.bulk.description")}</p>
      </header>
      <BulkIncreaseForm
        categories={categories.map(({ id, label }) => ({ id, label }))}
        suppliers={suppliers}
        fixedLists={lists
          .filter((list) => list.type === "fixed")
          .map(({ id, name }) => ({ id, name }))}
      />
    </main>
  );
}
