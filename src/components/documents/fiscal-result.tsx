"use client";

import { CheckCircle2, Clock, FileText, TriangleAlert, XCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

import { retryPendingAction } from "@/app/(app)/mostrador/comprobantes/actions";
import type { ShareLinks } from "@/app/(app)/mostrador/comprobantes/share";
import { WhatsAppButton } from "@/components/whatsapp-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/domain/money";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

import { Kbd } from "./kbd";
import type { DeliveryOutcome, FiscalOutcome, ReceiptState } from "./outcomes";

/** PDF + WhatsApp buttons of an issued document. */
export function ShareButtons({ links }: { links: ShareLinks }) {
  return (
    <>
      {links.pdfHref ? (
        <a
          href={links.pdfHref}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          <FileText aria-hidden="true" />
          {t("documents.actions.pdf")}
        </a>
      ) : (
        <span title={links.pdfUnavailable ?? undefined} className="inline-flex cursor-not-allowed">
          <Button variant="outline" size="lg" disabled>
            <FileText aria-hidden="true" />
            {t("documents.actions.pdf")}
          </Button>
        </span>
      )}
      <WhatsAppButton href={links.whatsapp.href} disabledReason={links.whatsapp.disabledReason} />
    </>
  );
}

const STATE_STYLE = {
  authorized: { icon: CheckCircle2, box: "border-emerald-300 bg-emerald-50", title: "text-emerald-900" },
  pending: { icon: Clock, box: "border-amber-300 bg-amber-50", title: "text-amber-950" },
  processing_failed: { icon: TriangleAlert, box: "border-amber-400 bg-amber-50", title: "text-amber-950" },
  rejected: { icon: XCircle, box: "border-destructive/40 bg-destructive/5", title: "text-destructive" },
} as const;

/** A button of the result screen: an action or a link. */
export type ResultAction = { label: string; onClick: () => void } | { label: string; href: string };

/** What a sale adds to the fiscal result (from `SaleOutcome`, read from what is stored). */
export interface SaleResultExtras {
  delivery: DeliveryOutcome;
  paymentTerm: "cash" | "account" | null;
  receipt: ReceiptState;
  reused: boolean;
  notices: string[];
  /** Something failed after the invoice was committed. */
  warnings: string[];
  /** If the invoice is (or ends up) rejected: the delivery note that already took the goods. */
  goodsLeftLabel: string | null;
  /** What the sale created besides the invoice (receipt, delivery notes), as links (T21). */
  createdLinks?: { label: string; href: string }[];
}

function ActionButton({
  action,
  variant,
  buttonRef,
  kbd,
}: {
  action: ResultAction;
  variant: "default" | "outline" | "ghost";
  buttonRef?: (element: HTMLElement | null) => void;
  kbd?: boolean;
}) {
  if ("href" in action) {
    return (
      <Link ref={buttonRef} href={action.href} className={buttonVariants({ variant, size: "lg" })}>
        {action.label}
        {kbd ? <Kbd>Enter</Kbd> : null}
      </Link>
    );
  }
  return (
    <Button ref={buttonRef} variant={variant} size="lg" onClick={action.onClick}>
      {action.label}
      {kbd ? <Kbd>Enter</Kbd> : null}
    </Button>
  );
}

/**
 * What happened with an invoice or credit note: authorized (number, CAE, PDF / WhatsApp),
 * pending CAE (calm explanation + "reintentar ahora"), processing failed (retry this one) or
 * rejected by ARCA (its messages). The primary action gets the focus so Enter continues. After a
 * rejection whose goods already left, the primary action is "facturar el remito" (DECISIONES 77).
 */
export function FiscalResult({
  outcome: initial,
  links: initialLinks,
  sale,
  primary,
}: {
  outcome: FiscalOutcome;
  links: ShareLinks;
  sale?: SaleResultExtras | null;
  /**
   * The main button: "nuevo comprobante" (focused); `whenRejected` replaces it after a rejection
   * (also one that a retry of a pending invoice gets), with an optional second button.
   */
  primary?: ResultAction & { whenRejected?: ResultAction; secondaryWhenRejected?: ResultAction };
}) {
  const [outcome, setOutcome] = useState(initial);
  const [links, setLinks] = useState(initialLinks);
  const [error, setError] = useState<string | null>(null);
  const [retrying, startRetry] = useTransition();
  const primaryRef = useRef<HTMLElement | null>(null);
  const style = STATE_STYLE[outcome.state];
  const Icon = style.icon;

  useEffect(() => {
    primaryRef.current?.focus();
  }, [outcome.state]);

  function retry() {
    setError(null);
    startRetry(async () => {
      try {
        const result = await retryPendingAction(outcome.documentId);
        if (result.ok) {
          setOutcome(result.outcome);
          setLinks(result.links);
        } else {
          setError(result.error);
        }
      } catch {
        setError(t("counter.errors.network"));
      }
    });
  }

  const rejected = outcome.state === "rejected";
  const main = (rejected ? primary?.whenRejected : undefined) ?? primary;
  const secondary = rejected ? primary?.secondaryWhenRejected : undefined;
  const canRetry = outcome.state === "pending" || outcome.state === "processing_failed";
  const goodsLeft = rejected ? (sale?.goodsLeftLabel ?? null) : null;
  const paymentTerm = sale?.paymentTerm ?? null;
  const receiptText =
    sale === undefined || sale === null || paymentTerm !== "cash" || rejected
      ? null
      : sale.receipt === "issued" || (sale.receipt === "on_authorization" && outcome.state === "authorized")
        ? t("counter.result.cashReceipt")
        : sale.receipt === "on_authorization"
          ? t("counter.result.cashReceiptPending")
          : sale.receipt === "missing"
            ? t("counter.result.cashReceiptMissing")
            : null;

  return (
    <section className={cn("flex flex-col gap-4 rounded-xl border-2 p-5", style.box)} aria-live="polite">
      <div className="flex items-start gap-3">
        <Icon aria-hidden="true" className={cn("mt-0.5 size-7 shrink-0", style.title)} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className={cn("text-xl font-semibold", style.title)}>
            {t(`counter.result.fiscal.${outcome.state}.title`, { label: outcome.label })}
          </h2>
          {goodsLeft === null ? <p className="text-sm">{t(`counter.result.fiscal.${outcome.state}.body`)}</p> : null}
          {sale?.reused ? <p className="text-sm font-medium">{t("counter.result.reused")}</p> : null}
        </div>
      </div>

      {goodsLeft !== null ? (
        <div role="alert" className="rounded-lg border-2 border-amber-400 bg-amber-50 p-3 text-amber-950">
          <p className="font-semibold">{t("counter.result.goodsLeftTitle")}</p>
          <p className="text-sm">{t("counter.result.goodsLeftBody", { label: goodsLeft })}</p>
        </div>
      ) : null}

      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr_auto_1fr]">
        <dt className="text-muted-foreground">{t("counter.result.total")}</dt>
        <dd className="font-semibold tabular-nums">{formatMoney(outcome.total)}</dd>
        {outcome.number ? (
          <>
            <dt className="text-muted-foreground">{t("counter.result.number")}</dt>
            <dd className="font-mono">{outcome.number}</dd>
          </>
        ) : null}
        {outcome.cae ? (
          <>
            <dt className="text-muted-foreground">{t("counter.result.cae")}</dt>
            <dd className="font-mono">{outcome.cae}</dd>
            <dt className="text-muted-foreground">{t("counter.result.caeDueDate")}</dt>
            <dd className="tabular-nums">{outcome.caeDueDate}</dd>
          </>
        ) : null}
        {paymentTerm ? (
          <>
            <dt className="text-muted-foreground">{t("counter.invoice.paymentTerm")}</dt>
            <dd>{t(`arca.paymentTerms.${paymentTerm}`)}</dd>
          </>
        ) : null}
      </dl>

      {outcome.unavailableText ? <p className="text-sm text-muted-foreground">{outcome.unavailableText}</p> : null}
      {outcome.messages.length > 0 ? (
        <ul className="list-disc pl-5 text-sm">
          {outcome.messages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      ) : null}
      {receiptText ? <p className="text-sm">{receiptText}</p> : null}
      {sale?.delivery.text && goodsLeft === null ? (
        <div className="text-sm">
          <p className="font-medium">{sale.delivery.text}</p>
          {sale.delivery.stockWarnings.length > 0 ? (
            <ul className="mt-1 list-disc pl-5 text-amber-900">
              {sale.delivery.stockWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {sale?.createdLinks && sale.createdLinks.length > 0 && !rejected ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="text-muted-foreground">{t("counter.result.createdTitle")}</span>
          {sale.createdLinks.map((link) => (
            <Link key={link.href} href={link.href} className="font-medium underline underline-offset-4">
              {link.label}
            </Link>
          ))}
        </p>
      ) : null}
      {sale && sale.notices.length > 0 ? (
        <ul className="list-disc pl-5 text-sm font-medium text-amber-950">
          {sale.notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      ) : null}
      {sale && sale.warnings.length > 0 ? (
        <div className="text-sm text-amber-950">
          <p className="font-medium">{t("counter.result.warningsTitle")}</p>
          <ul className="list-disc pl-5">
            {sale.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {main ? <ActionButton action={main} variant="default" buttonRef={(element) => { primaryRef.current = element; }} kbd /> : null}
        {secondary ? <ActionButton action={secondary} variant="outline" /> : null}
        {canRetry ? (
          <Button variant={main ? "outline" : "default"} size="lg" onClick={retry} disabled={retrying}>
            {retrying ? t("counter.result.retrying") : t("counter.result.retry")}
          </Button>
        ) : null}
        {outcome.state !== "rejected" ? <ShareButtons links={links} /> : null}
        <Link href={links.detailHref} className={buttonVariants({ variant: "ghost", size: "lg" })}>
          {t("counter.result.viewDetail")}
        </Link>
      </div>
    </section>
  );
}
