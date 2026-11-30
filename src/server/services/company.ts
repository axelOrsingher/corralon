import { asc, eq } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import type { MonotaxInvoiceLetter, VatCondition } from "@/domain/types";
import { company } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, writeAudit } from "./audit";

export interface CompanySettings {
  id: number;
  legalName: string;
  /** CUIT, digits only. */
  taxId: string;
  vatCondition: VatCondition;
  arcaPointOfSale: number;
  /** Letter of the invoices issued to monotax customers (DECISIONES 19). */
  monotaxInvoiceLetter: MonotaxInvoiceLetter;
  /** Fiscal data printed on invoices; null until loaded. */
  address: string | null;
  grossIncomeNumber: string | null;
  /** "YYYY-MM-DD". */
  activityStartDate: string | null;
}

const settingsColumns = {
  id: company.id,
  legalName: company.legalName,
  taxId: company.taxId,
  vatCondition: company.vatCondition,
  arcaPointOfSale: company.arcaPointOfSale,
  monotaxInvoiceLetter: company.monotaxInvoiceLetter,
  address: company.address,
  grossIncomeNumber: company.grossIncomeNumber,
  activityStartDate: company.activityStartDate,
};

/** The company of this installation (single-company system). Throws `company_not_configured`. */
export async function getCompanySettings(db: Db): Promise<CompanySettings> {
  const [row] = await db.select(settingsColumns).from(company).orderBy(asc(company.id)).limit(1);
  if (row === undefined) throw new DomainError("company_not_configured");
  return row;
}

/**
 * Changes the letter of the invoices issued to monotax customers. It only affects invoices
 * issued from now on. Audited with the previous and the new value; saving the same letter
 * writes nothing.
 */
export async function setMonotaxInvoiceLetter(
  db: Db,
  input: { letter: MonotaxInvoiceLetter },
  actor: Actor,
): Promise<CompanySettings> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select(settingsColumns)
      .from(company)
      .orderBy(asc(company.id))
      .limit(1)
      .for("update");
    if (current === undefined) throw new DomainError("company_not_configured");
    if (current.monotaxInvoiceLetter === input.letter) return current;

    await tx
      .update(company)
      .set({ monotaxInvoiceLetter: input.letter })
      .where(eq(company.id, current.id));
    await writeAudit(tx, actor, {
      entity: "company",
      entityId: current.id,
      action: "update",
      data: {
        changes: {
          monotaxInvoiceLetter: { from: current.monotaxInvoiceLetter, to: input.letter },
        },
      },
    });
    return { ...current, monotaxInvoiceLetter: input.letter };
  });
}
