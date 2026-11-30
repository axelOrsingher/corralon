"use client";

import { Clock } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { retryAllPendingAction } from "@/app/(app)/mostrador/comprobantes/actions";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n/es";

/** "N comprobantes pendientes de CAE" with "reintentar todos". */
export function PendingBanner({ count, listHref }: { count: number; listHref: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function retryAll() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await retryAllPendingAction();
        if (!result.ok) {
          setError(result.error);
          return;
        }
        toast.success(
          t("documents.pending.retried", {
            authorized: result.authorized,
            pending: result.pending + result.failed,
            rejected: result.rejected,
          }),
        );
        router.refresh();
      } catch {
        setError(t("counter.errors.network"));
      }
    });
  }

  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <Clock aria-hidden="true" className="size-5 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">
          {count === 1 ? t("documents.pending.one") : t("documents.pending.many", { count })}
        </span>{" "}
        {t("documents.pending.hint")}
      </p>
      <Link href={listHref} className="font-medium underline underline-offset-4">
        {t("documents.pending.show")}
      </Link>
      <Button variant="outline" onClick={retryAll} disabled={pending}>
        {pending ? t("counter.result.retrying") : t("documents.pending.retryAll")}
      </Button>
      {error ? <p className="w-full text-destructive">{error}</p> : null}
    </div>
  );
}
