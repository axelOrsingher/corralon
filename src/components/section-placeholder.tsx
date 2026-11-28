import Link from "next/link";

import { t } from "@/i18n/es";

/** Temporary body for the role sections until their screens exist. */
export function SectionPlaceholder({ title }: { title: string }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground">{t("common.underConstruction")}</p>
      <Link href="/" className="text-primary underline underline-offset-4">
        {t("common.backToHome")}
      </Link>
    </main>
  );
}
