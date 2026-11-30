import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { t } from "@/i18n/es";

/** "Anterior · Página 2 de 5 · Siguiente" with big touch targets; nothing when one page. */
export function WarehousePager({
  page,
  pageCount,
  hrefFor,
}: {
  page: number;
  pageCount: number;
  hrefFor: (page: number) => string;
}) {
  if (pageCount <= 1) return null;
  const link = "min-h-12 px-4 text-base";
  return (
    <nav className="flex items-center justify-between gap-2" aria-label={t("warehouse.pager.page", { page, pages: pageCount })}>
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} className={buttonVariants({ variant: "outline", className: link })}>
          {t("warehouse.pager.previous")}
        </Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground">{t("warehouse.pager.page", { page, pages: pageCount })}</span>
      {page < pageCount ? (
        <Link href={hrefFor(page + 1)} className={buttonVariants({ variant: "outline", className: link })}>
          {t("warehouse.pager.next")}
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
