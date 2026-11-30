"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n/es";
import type { ActionResult } from "@/lib/action-result";
import type { VoidStockpileDeliveryInput } from "@/server/stockpile-delivery";

/**
 * "Anular entrega" of one issued stockpile delivery: a confirm dialog with a required reason.
 * The goods go back to stock and to the customer's pending (`voidStockpileDelivery`, re-checked
 * on the server). `action` is the area's own server action (counter / admin only).
 */
export function VoidStockpileDeliveryButton({
  documentId,
  label,
  action,
}: {
  documentId: number;
  /** "Remito X 0003-00000042". */
  label: string;
  action: (input: VoidStockpileDeliveryInput) => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (reason.trim() === "") {
      setError(t("stockpiles.voidDelivery.reasonRequired"));
      return;
    }
    startTransition(async () => {
      const result = await action({ documentId, reason });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      setReason("");
      toast.success(t("stockpiles.voidDelivery.done"));
      router.refresh();
    });
  }

  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t("stockpiles.voidDelivery.action")}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (pending ? null : setOpen(next))}>
        <DialogContent className="sm:max-w-md">
          <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
            <DialogHeader>
              <DialogTitle className="text-lg">{t("stockpiles.voidDelivery.title", { number: label })}</DialogTitle>
              <DialogDescription>{t("stockpiles.voidDelivery.body")}</DialogDescription>
            </DialogHeader>
            <label htmlFor={`void-delivery-${documentId}`} className="text-sm font-medium">
              {t("stockpiles.voidDelivery.reason")}
            </label>
            <Input
              id={`void-delivery-${documentId}`}
              autoFocus
              value={reason}
              maxLength={1000}
              placeholder={t("stockpiles.voidDelivery.reasonPlaceholder")}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending}
            />
            {error ? (
              <p role="alert" className="text-sm font-medium text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
                {t("stockpiles.voidDelivery.cancel")}
              </Button>
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? t("stockpiles.voidDelivery.submitting") : t("stockpiles.voidDelivery.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
