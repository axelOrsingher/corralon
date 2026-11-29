import { notFound } from "next/navigation";

import { formatDocNumber } from "@/domain/customer";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listPriceLists } from "@/server/services/catalog";
import { getCustomer } from "@/server/services/customers";

import { CustomerForm } from "../../customer-form";

export default async function EditCustomerPage({
  params,
}: PageProps<"/mostrador/clientes/[id]/editar">) {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  const db = getDb();
  const [customer, priceLists] = await Promise.all([
    id === null ? null : getCustomer(db, id),
    listPriceLists(db),
  ]);
  if (!customer) notFound();

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("customers.edit")}</h1>
        <p className="text-muted-foreground">{customer.legalName}</p>
      </header>
      <CustomerForm
        customer={{
          id: customer.id,
          legalName: customer.legalName,
          vatCondition: customer.vatCondition,
          docType: customer.docType,
          docNumber: customer.docNumber
            ? formatDocNumber(customer.docType, customer.docNumber)
            : "",
          address: customer.address ?? "",
          phone: customer.phone ?? "",
          email: customer.email ?? "",
          priceListId: customer.priceListId,
          active: customer.active,
          isGeneric: customer.isGeneric,
        }}
        priceLists={priceLists}
        cancelHref={`/mostrador/clientes/${customer.id}`}
      />
    </main>
  );
}
