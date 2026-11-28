import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { t } from "@/i18n/es";

export default function NotFound() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{t("notFound.title")}</h1>
      <p className="max-w-md text-muted-foreground">{t("notFound.description")}</p>
      <Link href="/" className={buttonVariants({ variant: "outline", size: "lg" })}>
        {t("notFound.back")}
      </Link>
    </main>
  );
}
