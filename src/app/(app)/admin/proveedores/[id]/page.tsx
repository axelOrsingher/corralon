import { notFound } from "next/navigation";

import { formatDocNumber } from "@/domain/customer";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getSupplier } from "@/server/services/suppliers";

import { SupplierForm } from "../supplier-form";

export default async function EditSupplierPage({ params }: PageProps<"/admin/proveedores/[id]">) {
  await requireArea("admin");

  const id = parseRouteId((await params).id);
  const supplier = id === null ? null : await getSupplier(getDb(), id);
  if (!supplier) notFound();

  return (
    <main className="flex w-full max-w-2xl flex-1 flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("suppliers.edit")}</h1>
        <p className="text-muted-foreground">{supplier.legalName}</p>
      </header>
      <SupplierForm
        supplier={{
          id: supplier.id,
          legalName: supplier.legalName,
          taxId: supplier.taxId ? formatDocNumber("cuit", supplier.taxId) : "",
          phone: supplier.phone ?? "",
          email: supplier.email ?? "",
        }}
      />
    </main>
  );
}
