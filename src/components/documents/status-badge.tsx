import { Badge } from "@/components/ui/badge";
import type { QuoteProgress } from "@/domain/quote-progress";
import type { DocumentStatus } from "@/domain/types";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

const STATUS_CLASS: Record<DocumentStatus, string> = {
  draft: "border-dashed border-foreground/30 bg-transparent text-muted-foreground",
  issued: "bg-sky-100 text-sky-900",
  pending_cae: "bg-amber-100 text-amber-900",
  authorized: "bg-emerald-100 text-emerald-900",
  voided: "bg-muted text-muted-foreground line-through decoration-1",
};

/** "Facturado" / "Facturado parcial": derived state of an issued quote (`quoteProgress`). */
export function QuoteProgressBadge({ progress }: { progress: QuoteProgress }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "border-transparent",
        progress === "invoiced" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900",
      )}
    >
      {t(`documents.progress.${progress}`)}
    </Badge>
  );
}

/** Borrador, Emitido, Pendiente de CAE, Autorizado, Anulado. */
export function DocumentStatusBadge({ status, className }: { status: DocumentStatus; className?: string }) {
  return (
    <Badge variant="outline" className={cn("border-transparent", STATUS_CLASS[status], className)}>
      {t(`documents.statuses.${status}`)}
    </Badge>
  );
}
