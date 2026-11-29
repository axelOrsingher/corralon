import { and, asc, count, eq, ne, or, sql, type SQL } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { parseDocNumber } from "@/domain/tax-id";
import { normalizeName } from "@/domain/text";
import { articles, suppliers } from "@/server/db/schema";
import type { Db, Tx } from "@/server/db/types";

import { type Actor, diffFields, writeAudit } from "./audit";
import {
  escapeLike,
  foldedContains,
  isValidEmail,
  numericTerm,
  optionalText,
  searchTerms,
} from "./search";

export type SupplierRow = {
  id: number;
  legalName: string;
  /** CUIT, digits only. */
  taxId: string | null;
  phone: string | null;
  email: string | null;
};

export type SupplierListRow = SupplierRow & {
  /** Articles (active or not) that have this supplier. */
  articleCount: number;
};

export type SupplierInput = {
  legalName: string;
  /** As typed (dashes allowed); stored as digits only. Empty = no CUIT. */
  taxId?: string | null;
  phone?: string | null;
  email?: string | null;
};

const supplierColumns = {
  id: suppliers.id,
  legalName: suppliers.legalName,
  taxId: suppliers.taxId,
  phone: suppliers.phone,
  email: suppliers.email,
};

/** Every word has to be in the name; a word made of digits may be part of the CUIT instead. */
function searchCondition(query: string): SQL | undefined {
  const conditions = searchTerms(query).map((term) => {
    const digits = numericTerm(term);
    if (digits === null) return foldedContains(suppliers.legalName, term);
    return or(
      foldedContains(suppliers.legalName, term),
      sql`${suppliers.taxId} like ${`%${escapeLike(digits)}%`}`,
    );
  });
  return conditions.length > 0 ? and(...conditions) : undefined;
}

/** All suppliers matching the query (a yard has a few dozen), by name, with article count. */
export async function listSuppliers(db: Db, query = ""): Promise<SupplierListRow[]> {
  return db
    .select({ ...supplierColumns, articleCount: count(articles.id) })
    .from(suppliers)
    .leftJoin(articles, eq(articles.supplierId, suppliers.id))
    .where(searchCondition(query))
    .groupBy(suppliers.id)
    .orderBy(asc(suppliers.legalName), asc(suppliers.id));
}

export async function getSupplier(db: Db, id: number): Promise<SupplierRow | null> {
  const [row] = await db
    .select(supplierColumns)
    .from(suppliers)
    .where(eq(suppliers.id, id))
    .limit(1);
  return row ?? null;
}

type SupplierValues = Omit<SupplierRow, "id">;

function normalizeInput(input: SupplierInput): SupplierValues {
  const legalName = normalizeName(input.legalName);
  if (legalName === "") throw new DomainError("legal_name_required");

  const email = optionalText(input.email);
  if (email !== null && !isValidEmail(email)) throw new DomainError("invalid_email");

  const rawTaxId = optionalText(input.taxId);
  return {
    legalName,
    // Throws `invalid_cuit`.
    taxId: rawTaxId === null ? null : parseDocNumber("cuit", rawTaxId),
    phone: optionalText(input.phone),
    email,
  };
}

/** `suppliers.tax_id` is not unique in the database: two suppliers cannot share a CUIT. */
async function assertTaxIdIsFree(
  tx: Tx,
  taxId: string | null,
  exceptId: number | null,
): Promise<void> {
  if (taxId === null) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`suppliers.tax_id:${taxId}`}))`);
  const [other] = await tx
    .select({ legalName: suppliers.legalName })
    .from(suppliers)
    .where(
      and(eq(suppliers.taxId, taxId), exceptId === null ? undefined : ne(suppliers.id, exceptId)),
    )
    .orderBy(asc(suppliers.id))
    .limit(1);
  if (other) throw new DomainError("duplicate_supplier_tax_id", { name: other.legalName });
}

export async function createSupplier(
  db: Db,
  input: SupplierInput,
  actor: Actor,
): Promise<{ id: number }> {
  const values = normalizeInput(input);

  return db.transaction(async (tx) => {
    await assertTaxIdIsFree(tx, values.taxId, null);

    const [created] = await tx.insert(suppliers).values(values).returning({ id: suppliers.id });
    if (!created) throw new Error("Supplier insert returned no row");

    await writeAudit(tx, actor, {
      entity: "suppliers",
      entityId: created.id,
      action: "create",
      data: values,
    });
    return created;
  });
}

/** Writes one audit row with the changed fields (none when nothing changed). */
export async function updateSupplier(
  db: Db,
  id: number,
  input: SupplierInput,
  actor: Actor,
): Promise<{ id: number }> {
  const values = normalizeInput(input);

  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(suppliers).where(eq(suppliers.id, id)).for("update");
    if (!current) throw new DomainError("supplier_not_found");

    if (values.taxId !== current.taxId) await assertTaxIdIsFree(tx, values.taxId, id);

    const changes = diffFields<SupplierValues>(current, values);
    if (Object.keys(changes).length === 0) return { id };

    await tx.update(suppliers).set(values).where(eq(suppliers.id, id));
    await writeAudit(tx, actor, {
      entity: "suppliers",
      entityId: id,
      action: "update",
      data: { changes },
    });
    return { id };
  });
}
