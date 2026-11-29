"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { FormField, NativeSelect } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { vatConditionRequiresCuit } from "@/domain/customer";
import {
  CUSTOMER_DOC_TYPES,
  type CustomerDocType,
  VAT_CONDITIONS,
  type VatCondition,
} from "@/domain/types";
import { t } from "@/i18n/es";
import type { ActionFailure } from "@/lib/action-result";

import { type CustomerField, saveCustomer } from "./actions";

export type CustomerFormValues = {
  id: number;
  legalName: string;
  vatCondition: VatCondition;
  docType: CustomerDocType | null;
  /** Already formatted for display (XX-XXXXXXXX-X). */
  docNumber: string;
  address: string;
  phone: string;
  email: string;
  priceListId: number | null;
  active: boolean;
  isGeneric: boolean;
};

type Props = {
  /** Undefined = new customer. */
  customer?: CustomerFormValues;
  priceLists: readonly { id: number; name: string }[];
  /** Where "Cancelar" goes. */
  cancelHref: string;
};

export function CustomerForm({ customer, priceLists, cancelHref }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<ActionFailure<CustomerField> | null>(null);
  const [vatCondition, setVatCondition] = useState<VatCondition>(
    customer?.vatCondition ?? "final_consumer",
  );
  const [docType, setDocType] = useState<CustomerDocType | "">(customer?.docType ?? "");

  const isGeneric = customer?.isGeneric ?? false;
  const requiresCuit = vatConditionRequiresCuit(vatCondition);
  const docTypes = requiresCuit ? (["cuit"] as const) : CUSTOMER_DOC_TYPES;
  const invalid = (field: CustomerField) => (failure?.field === field ? true : undefined);

  function changeVatCondition(next: VatCondition) {
    setVatCondition(next);
    if (vatConditionRequiresCuit(next)) setDocType("cuit");
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setFailure(null);
    startTransition(async () => {
      const result = await saveCustomer(customer?.id ?? null, formData);
      if (result.ok) {
        toast.success(t("customers.saved"));
        router.push(`/mostrador/clientes/${result.id}`);
      } else {
        setFailure(result);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
      {isGeneric ? (
        <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
          {t("customers.form.genericNotice")}
        </p>
      ) : null}

      <FormField htmlFor="legalName" label={t("customers.form.legalName")}>
        <Input
          id="legalName"
          name="legalName"
          defaultValue={customer?.legalName ?? ""}
          maxLength={200}
          required
          autoFocus={!isGeneric}
          readOnly={isGeneric}
          autoComplete="off"
          aria-invalid={invalid("legalName")}
          className="h-9"
        />
      </FormField>

      <div className="grid gap-5 sm:grid-cols-3">
        <FormField htmlFor="vatCondition" label={t("customers.form.vatCondition")}>
          {/* A disabled control is not posted: the generic customer sends it hidden. */}
          {isGeneric ? <input type="hidden" name="vatCondition" value={vatCondition} /> : null}
          <NativeSelect
            id="vatCondition"
            name={isGeneric ? undefined : "vatCondition"}
            value={vatCondition}
            onChange={(event) => changeVatCondition(event.target.value as VatCondition)}
            disabled={isGeneric}
            aria-invalid={invalid("vatCondition")}
          >
            {VAT_CONDITIONS.map((value) => (
              <option key={value} value={value}>
                {t(`customers.vatConditions.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </FormField>

        <FormField htmlFor="docType" label={t("customers.form.docType")}>
          <NativeSelect
            id="docType"
            name="docType"
            value={docType}
            onChange={(event) => setDocType(event.target.value as CustomerDocType | "")}
            disabled={isGeneric}
            aria-invalid={invalid("docType")}
          >
            {requiresCuit ? null : <option value="">{t("customers.noDocument")}</option>}
            {docTypes.map((value) => (
              <option key={value} value={value}>
                {t(`customers.docTypes.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </FormField>

        <FormField htmlFor="docNumber" label={t("customers.form.docNumber")}>
          <Input
            id="docNumber"
            name="docNumber"
            defaultValue={customer?.docNumber ?? ""}
            maxLength={30}
            inputMode="numeric"
            autoComplete="off"
            disabled={isGeneric || docType === ""}
            aria-invalid={invalid("docNumber")}
            className="h-9"
          />
        </FormField>
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">{t("customers.form.docNumberHint")}</p>

      <FormField htmlFor="address" label={t("customers.form.address")}>
        <Input
          id="address"
          name="address"
          defaultValue={customer?.address ?? ""}
          maxLength={300}
          autoComplete="off"
          className="h-9"
        />
      </FormField>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormField htmlFor="phone" label={t("customers.form.phone")}>
          <Input
            id="phone"
            name="phone"
            type="tel"
            defaultValue={customer?.phone ?? ""}
            maxLength={60}
            autoComplete="off"
            className="h-9"
          />
        </FormField>
        <FormField htmlFor="email" label={t("customers.form.email")}>
          <Input
            id="email"
            name="email"
            type="email"
            defaultValue={customer?.email ?? ""}
            maxLength={254}
            autoComplete="off"
            aria-invalid={invalid("email")}
            className="h-9"
          />
        </FormField>
      </div>

      <FormField
        htmlFor="priceListId"
        label={t("customers.form.priceList")}
        className="sm:max-w-xs"
      >
        <NativeSelect
          id="priceListId"
          name="priceListId"
          defaultValue={customer?.priceListId ?? ""}
          aria-invalid={invalid("priceListId")}
        >
          <option value="">{t("customers.defaultPriceList")}</option>
          {priceLists.map((list) => (
            <option key={list.id} value={list.id}>
              {list.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>

      {customer ? (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-2 text-sm font-medium">
            {isGeneric ? <input type="hidden" name="active" value="on" /> : null}
            <input
              type="checkbox"
              name={isGeneric ? undefined : "active"}
              defaultChecked={customer.active}
              disabled={isGeneric}
              className="size-4 accent-primary"
            />
            {t("customers.form.active")}
          </label>
          <p className="text-xs text-muted-foreground">{t("customers.form.activeHint")}</p>
        </div>
      ) : null}

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.error}
        </p>
      ) : null}

      <div className="flex gap-2">
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? t("customers.form.saving") : t("customers.form.save")}
        </Button>
        <Link href={cancelHref} className={buttonVariants({ variant: "outline", size: "lg" })}>
          {t("customers.form.cancel")}
        </Link>
      </div>
    </form>
  );
}
