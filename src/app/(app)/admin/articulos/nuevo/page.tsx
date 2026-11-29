import Link from "next/link";

import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listCategories, listSupplierOptions, listUnits } from "@/server/services/catalog";

import { ArticleForm } from "../article-form";

export default async function NewArticlePage() {
  await requireArea("admin");

  const db = getDb();
  const [units, categories, suppliers] = await Promise.all([
    listUnits(db),
    listCategories(db),
    listSupplierOptions(db),
  ]);

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href="/admin/articulos"
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("articles.back")}
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">{t("articles.new")}</h1>
      <ArticleForm
        units={units}
        categories={categories}
        suppliers={suppliers}
        cancelHref="/admin/articulos"
      />
    </main>
  );
}
