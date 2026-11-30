import { t } from "@/i18n/es";

/**
 * Suspense boundary of the counter area: a client navigation between its pages shows this
 * while the page reads the session and the database (DECISIONES 37).
 */
export default function CounterLoading() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-8" aria-busy="true">
      <p role="status" className="text-sm text-muted-foreground">
        {t("auth.loading")}
      </p>
      <div className="h-8 w-64 animate-pulse rounded-lg bg-muted" />
      <div className="h-40 w-full animate-pulse rounded-xl bg-muted/70" />
    </main>
  );
}
