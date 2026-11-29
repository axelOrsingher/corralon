"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { FormField } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n/es";
import type { ActionFailure } from "@/lib/action-result";

import { saveSupplier, type SupplierField } from "./actions";

const LIST_PATH = "/admin/proveedores";

export type SupplierFormValues = {
  id: number;
  legalName: string;
  /** Already formatted for display (XX-XXXXXXXX-X). */
  taxId: string;
  phone: string;
  email: string;
};

/** `supplier` undefined = new supplier. */
export function SupplierForm({ supplier }: { supplier?: SupplierFormValues }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<ActionFailure<SupplierField> | null>(null);
  const invalid = (field: SupplierField) => (failure?.field === field ? true : undefined);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setFailure(null);
    startTransition(async () => {
      const result = await saveSupplier(supplier?.id ?? null, formData);
      if (result.ok) {
        toast.success(t("suppliers.saved"));
        router.push(LIST_PATH);
      } else {
        setFailure(result);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
      <FormField htmlFor="legalName" label={t("suppliers.form.legalName")}>
        <Input
          id="legalName"
          name="legalName"
          defaultValue={supplier?.legalName ?? ""}
          maxLength={200}
          required
          autoFocus
          autoComplete="off"
          aria-invalid={invalid("legalName")}
          className="h-9"
        />
      </FormField>

      <FormField
        htmlFor="taxId"
        label={t("suppliers.form.taxId")}
        hint={t("suppliers.form.taxIdHint")}
        className="sm:max-w-xs"
      >
        <Input
          id="taxId"
          name="taxId"
          defaultValue={supplier?.taxId ?? ""}
          maxLength={30}
          inputMode="numeric"
          autoComplete="off"
          aria-invalid={invalid("taxId")}
          className="h-9"
        />
      </FormField>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormField htmlFor="phone" label={t("suppliers.form.phone")}>
          <Input
            id="phone"
            name="phone"
            type="tel"
            defaultValue={supplier?.phone ?? ""}
            maxLength={60}
            autoComplete="off"
            className="h-9"
          />
        </FormField>
        <FormField htmlFor="email" label={t("suppliers.form.email")}>
          <Input
            id="email"
            name="email"
            type="email"
            defaultValue={supplier?.email ?? ""}
            maxLength={254}
            autoComplete="off"
            aria-invalid={invalid("email")}
            className="h-9"
          />
        </FormField>
      </div>

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.error}
        </p>
      ) : null}

      <div className="flex gap-2">
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? t("suppliers.form.saving") : t("suppliers.form.save")}
        </Button>
        <Link href={LIST_PATH} className={buttonVariants({ variant: "outline", size: "lg" })}>
          {t("suppliers.form.cancel")}
        </Link>
      </div>
    </form>
  );
}
