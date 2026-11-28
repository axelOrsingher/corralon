import { t } from "@/i18n/es";

/** Temporary body for screens that later tasks build. */
export function SectionPlaceholder({ title }: { title: string }) {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground">{t("common.underConstruction")}</p>
    </main>
  );
}
