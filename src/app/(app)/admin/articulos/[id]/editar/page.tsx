import Link from "next/link";
import { notFound } from "next/navigation";

import { normalizeVatRate } from "@/domain/totals";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { findArticle } from "@/server/services/articles";
import { listCategories, listSupplierOptions, listUnits } from "@/server/services/catalog";

import { ArticleForm } from "../../article-form";

export default async function EditArticlePage({
  params,
}: PageProps<"/admin/articulos/[id]/editar">) {
  await requireArea("admin");

  const id = parseRouteId((await params).id);
  const article = id === null ? null : await findArticle(getDb(), id);
  if (!article) notFound();

  const db = getDb();
  const [units, categories, suppliers] = await Promise.all([
    listUnits(db),
    listCategories(db),
    listSupplierOptions(db),
  ]);
  const detailHref = `/admin/articulos/${article.id}`;

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href={detailHref}
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {article.code} · {article.description}
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">{t("articles.edit")}</h1>
      <ArticleForm
        article={{
          id: article.id,
          code: article.code,
          description: article.description,
          unitId: article.unitId,
          categoryId: article.categoryId,
          supplierId: article.supplierId,
          supplierCode: article.supplierCode ?? "",
          vatRate: normalizeVatRate(article.vatRate),
          cost: article.cost,
          active: article.active,
        }}
        units={units}
        categories={categories}
        suppliers={suppliers}
        cancelHref={detailHref}
      />
    </main>
  );
}
