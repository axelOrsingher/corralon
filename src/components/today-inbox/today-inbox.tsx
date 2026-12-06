"use client";

import {
  ArrowRight,
  FileText,
  FileWarning,
  type LucideIcon,
  MessageCircle,
  Package,
  PackageX,
  UserMinus,
  Wallet,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  type InboxKind,
  dismissedStorageKey,
  parseDismissed,
  selectInboxEntries,
} from "@/domain/today-inbox";
import { t } from "@/i18n/es";

import type { InboxItemView } from "./inbox-items";

const KIND_ICONS: Record<InboxKind, LucideIcon> = {
  pending_cae: FileWarning,
  overdue_debt: Wallet,
  stale_quote: FileText,
  stockpile_shortage: PackageX,
  idle_stockpile: Package,
  cooling_customer: UserMinus,
};

// The day's dismissals live in the browser (localStorage), keyed by date: tomorrow starts clean
// and nothing is written to the database (DECISIONES 94). A tiny external store so every
// component reading it re-renders after a change, and the server render (no storage) shows all.
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, keys: ReadonlySet<string>): void {
  try {
    if (keys.size === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify([...keys]));
  } catch {
    // Storage unavailable (private mode, full): the dismissal lasts until the page reloads.
  }
  for (const listener of listeners) listener();
}

export interface TodayInboxProps {
  /** `YYYY-MM-DD` (Argentina). */
  today: string;
  /** "Sábado 5 de diciembre". */
  dateLabel: string;
  /** Every candidate of the day; the limits and order apply here. */
  items: InboxItemView[];
  /** The server read only part of some kind (`TodayInbox.truncated`): do not count what is left. */
  truncated: boolean;
}

/**
 * The "Hoy" inbox: at most 8 proposals, invoices without CAE first and then by money at stake.
 * Each one links to its screen; the ones about a customer open WhatsApp with the message
 * written (sending it marks it done). "Descartar" hides it for the day, with "Deshacer".
 */
export function TodayInbox({ today, dateLabel, items, truncated }: TodayInboxProps) {
  const storageKey = dismissedStorageKey(today);
  const raw = useSyncExternalStore(
    subscribe,
    () => readStorage(storageKey),
    () => null,
  );
  const dismissed = useMemo(() => parseDismissed(raw), [raw]);
  const { shown, hidden } = useMemo(() => selectInboxEntries(items, dismissed), [items, dismissed]);

  const setDismissed = useCallback(
    (key: string, value: boolean) => {
      const next = parseDismissed(readStorage(storageKey));
      if (value) next.add(key);
      else next.delete(key);
      writeStorage(storageKey, next);
    },
    [storageKey],
  );

  const hide = useCallback(
    (key: string, message: string) => {
      setDismissed(key, true);
      toast(message, { action: { label: t("today.undo"), onClick: () => setDismissed(key, false) } });
    },
    [setDismissed],
  );

  return (
    <section aria-labelledby="today-title" className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <p className="text-sm font-medium text-muted-foreground">{dateLabel}</p>
        <h1 id="today-title" className="text-2xl font-semibold tracking-tight">
          {t("today.title")}
        </h1>
        <p className="text-muted-foreground">{t("today.subtitle")}</p>
      </header>

      {shown.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-xl bg-card p-6 ring-1 ring-foreground/10">
          <p className="font-medium">{dismissed.size > 0 ? t("today.allDismissed") : t("today.empty")}</p>
          {dismissed.size > 0 ? (
            <Button variant="outline" size="sm" onClick={() => writeStorage(storageKey, new Set())}>
              {t("today.restore")}
            </Button>
          ) : null}
        </div>
      ) : (
        <ol className="flex flex-col gap-3">
          {shown.map((item) => (
            <InboxCard key={item.key} item={item} onHide={hide} />
          ))}
        </ol>
      )}

      {(hidden > 0 || truncated) && shown.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {truncated
            ? t("today.moreUncounted")
            : hidden === 1
              ? t("today.moreOne")
              : t("today.moreMany", { count: hidden })}
        </p>
      ) : null}
    </section>
  );
}

function InboxCard({
  item,
  onHide,
}: {
  item: InboxItemView;
  onHide: (key: string, message: string) => void;
}) {
  const Icon = KIND_ICONS[item.kind];
  const urgent = item.kind === "pending_cae";
  return (
    <li
      className={
        urgent
          ? "flex gap-3 rounded-xl bg-destructive/5 p-4 ring-1 ring-destructive/30"
          : "flex gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
      }
    >
      <span
        aria-hidden="true"
        className={
          urgent
            ? "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive"
            : "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/70"
        }
      >
        <Icon className="size-5" />
      </span>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-start justify-between gap-3">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{item.kindLabel}</p>
          <Button
            variant="ghost"
            size="icon-sm"
            className="-mt-1 -mr-1 text-muted-foreground"
            aria-label={t("today.dismissLabel", { title: item.title })}
            title={t("today.dismiss")}
            onClick={() => onHide(item.key, t("today.dismissed"))}
          >
            <X />
          </Button>
        </div>
        <p className="font-medium text-pretty">{item.title}</p>
        <p className="text-sm text-pretty text-muted-foreground">{item.detail}</p>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {item.whatsapp === null ? null : "url" in item.whatsapp ? (
            <a
              href={item.whatsapp.url}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants()}
              onClick={() => onHide(item.key, t("today.done"))}
            >
              <MessageCircle aria-hidden="true" />
              {t("today.whatsapp")}
            </a>
          ) : (
            <span title={item.whatsapp.disabledReason} className="inline-flex cursor-not-allowed">
              <Button variant="outline" disabled>
                <MessageCircle aria-hidden="true" />
                {t("today.whatsapp")}
              </Button>
            </span>
          )}
          <Link
            href={item.href}
            className={buttonVariants({ variant: item.whatsapp === null ? "default" : "outline" })}
          >
            {item.actionLabel}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      </div>
    </li>
  );
}
