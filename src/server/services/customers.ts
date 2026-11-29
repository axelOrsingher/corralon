import { and, asc, count, eq, ne, or, sql, type SQL } from "drizzle-orm";

import {
  GENERIC_CUSTOMER_COMPARABLE_NAME,
  isGenericCustomer,
  resolveCustomerDoc,
} from "@/domain/customer";
import { DomainError } from "@/domain/errors";
import { normalizeName } from "@/domain/text";
import type { CustomerDocType, VatCondition } from "@/domain/types";
import { accountBalances, customers, priceLists } from "@/server/db/schema";
import type { Db, Tx } from "@/server/db/types";

import { type Actor, diffFields, writeAudit } from "./audit";
import {
  digitsContain,
  escapeLike,
  foldedContains,
  isValidEmail,
  numericQuery,
  numericTerm,
  optionalText,
  phoneMatches,
  searchTerms,
} from "./search";

export type CustomerStatusFilter = "active" | "inactive" | "all";

export const CUSTOMERS_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_SEARCH_LIMIT = 50;

/** What the document editor needs to pick a customer (T14). */
export type CustomerSearchResult = {
  id: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  vatCondition: VatCondition;
  phone: string | null;
  /** Null = the default price list. */
  priceListId: number | null;
  active: boolean;
};

export type CustomerListRow = CustomerSearchResult & {
  priceListName: string | null;
  /** From the `account_balances` view. Positive = the customer owes. */
  balance: string;
};

export type CustomerDetail = CustomerListRow & {
  address: string | null;
  email: string | null;
  /** The "Consumidor Final" customer of anonymous sales (DECISIONES 25 and 38). */
  isGeneric: boolean;
};

export type CustomerInput = {
  legalName: string;
  vatCondition: VatCondition;
  docType: CustomerDocType | null;
  /** As typed (dashes, dots, spaces allowed); stored as digits only. */
  docNumber: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  /** Null = the default price list. */
  priceListId?: number | null;
  /** Defaults to true on create and to "unchanged" on update. */
  active?: boolean;
};

export type CustomerListParams = {
  query?: string;
  /** 1-based. */
  page?: number;
  pageSize?: number;
  status?: CustomerStatusFilter;
};

export type CustomerListResult = {
  rows: CustomerListRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

/**
 * Every word of the query has to appear in the name (ignoring case and accents); a word made
 * of digits may instead be part of the document number or of the phone. A query that is only
 * a number, even typed with spaces ("+54 249 4123456"), also matches as a whole against the
 * document and the phone (`phoneMatches`: digits only on both sides).
 */
function searchCondition(query: string): SQL | undefined {
  const conditions = searchTerms(query).map((term) => {
    const digits = numericTerm(term);
    if (digits === null) return foldedContains(customers.legalName, term);
    return or(
      foldedContains(customers.legalName, term),
      sql`${customers.docNumber} like ${`%${escapeLike(digits)}%`}`,
      digitsContain(customers.phone, digits),
    );
  });
  if (conditions.length === 0) return undefined;
  const byWords = and(...conditions);
  const wholeNumber = numericQuery(query);
  if (wholeNumber === null) return byWords;
  return or(
    byWords,
    sql`${customers.docNumber} like ${`%${escapeLike(wholeNumber)}%`}`,
    phoneMatches(customers.phone, wholeNumber),
  );
}

function statusCondition(status: CustomerStatusFilter): SQL | undefined {
  if (status === "all") return undefined;
  return eq(customers.active, status === "active");
}

const searchColumns = {
  id: customers.id,
  legalName: customers.legalName,
  docType: customers.docType,
  docNumber: customers.docNumber,
  vatCondition: customers.vatCondition,
  phone: customers.phone,
  priceListId: customers.priceListId,
  active: customers.active,
};

const listColumns = {
  ...searchColumns,
  priceListName: priceLists.name,
  balance: accountBalances.balance,
};

/**
 * Customer picker search: by name, document number or phone, ordered by name. Only active
 * customers unless `includeInactive`. An empty query returns the first `limit` customers.
 */
export async function searchCustomers(
  db: Db,
  query: string,
  limit = 10,
  options: { includeInactive?: boolean } = {},
): Promise<CustomerSearchResult[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), MAX_SEARCH_LIMIT);
  return db
    .select(searchColumns)
    .from(customers)
    .where(
      and(searchCondition(query), statusCondition(options.includeInactive ? "all" : "active")),
    )
    .orderBy(asc(customers.legalName), asc(customers.id))
    .limit(safeLimit);
}

/** Paginated list for the customers screen, with price list name and account balance. */
export async function listCustomers(
  db: Db,
  params: CustomerListParams = {},
): Promise<CustomerListResult> {
  const pageSize = Math.min(
    Math.max(Math.trunc(params.pageSize ?? CUSTOMERS_PAGE_SIZE) || 1, 1),
    MAX_PAGE_SIZE,
  );
  const where = and(searchCondition(params.query ?? ""), statusCondition(params.status ?? "active"));

  const [totals] = await db.select({ total: count() }).from(customers).where(where);
  const total = totals?.total ?? 0;
  const pageCount = Math.max(Math.ceil(total / pageSize), 1);
  // A page past the end (stale link, last row deactivated) shows the last page instead.
  const page = Math.min(Math.max(Math.trunc(params.page ?? 1) || 1, 1), pageCount);

  const rows = await db
    .select(listColumns)
    .from(customers)
    .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
    .leftJoin(priceLists, eq(priceLists.id, customers.priceListId))
    .where(where)
    .orderBy(asc(customers.legalName), asc(customers.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { rows, total, page, pageSize, pageCount };
}

export async function getCustomer(db: Db, id: number): Promise<CustomerDetail | null> {
  const [row] = await db
    .select({ ...listColumns, address: customers.address, email: customers.email })
    .from(customers)
    .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
    .leftJoin(priceLists, eq(priceLists.id, customers.priceListId))
    .where(eq(customers.id, id))
    .limit(1);
  return row ? { ...row, isGeneric: isGenericCustomer(row) } : null;
}

type CustomerValues = {
  legalName: string;
  vatCondition: VatCondition;
  docType: CustomerDocType | null;
  docNumber: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  priceListId: number | null;
  active: boolean;
};

/** Field-level validation and normalization shared by create and update (no DB access). */
function normalizeInput(input: CustomerInput, defaults: { active: boolean }): CustomerValues {
  const legalName = normalizeName(input.legalName);
  if (legalName === "") throw new DomainError("legal_name_required");

  const email = optionalText(input.email);
  if (email !== null && !isValidEmail(email)) throw new DomainError("invalid_email");

  return {
    legalName,
    vatCondition: input.vatCondition,
    ...resolveCustomerDoc(input),
    address: optionalText(input.address),
    phone: optionalText(input.phone),
    email,
    priceListId: input.priceListId ?? null,
    active: input.active ?? defaults.active,
  };
}

async function assertPriceListExists(tx: Tx, priceListId: number | null): Promise<void> {
  if (priceListId === null) return;
  const [list] = await tx
    .select({ id: priceLists.id })
    .from(priceLists)
    .where(eq(priceLists.id, priceListId))
    .limit(1);
  if (!list) throw new DomainError("price_list_not_found");
}

/**
 * `customers.doc_number` is not unique in the database (imports from the old system may bring
 * repeated documents, DECISIONES 25), so the rule lives here: a customer cannot be saved with
 * the document of another one. The advisory lock makes two concurrent saves of the same
 * document wait for each other.
 */
async function assertDocNumberIsFree(
  tx: Tx,
  docNumber: string | null,
  exceptId: number | null,
): Promise<void> {
  if (docNumber === null) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`customers.doc_number:${docNumber}`}))`);
  const [other] = await tx
    .select({ legalName: customers.legalName })
    .from(customers)
    .where(
      and(
        eq(customers.docNumber, docNumber),
        exceptId === null ? undefined : ne(customers.id, exceptId),
      ),
    )
    .orderBy(asc(customers.id))
    .limit(1);
  if (other) throw new DomainError("duplicate_doc_number", { name: other.legalName });
}

/** Only one customer may be the generic one (same name, no document). */
async function assertNotSecondGeneric(
  tx: Tx,
  values: CustomerValues,
  exceptId: number | null,
): Promise<void> {
  if (!isGenericCustomer(values)) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('customers.generic'))`);
  const [other] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        sql`${customers.docNumber} is null`,
        sql`lower(regexp_replace(trim(${customers.legalName}), '\\s+', ' ', 'g')) = ${GENERIC_CUSTOMER_COMPARABLE_NAME}`,
        exceptId === null ? undefined : ne(customers.id, exceptId),
      ),
    )
    .limit(1);
  if (other) throw new DomainError("generic_customer_name_reserved");
}

export async function createCustomer(
  db: Db,
  input: CustomerInput,
  actor: Actor,
): Promise<{ id: number }> {
  const values = normalizeInput(input, { active: true });

  return db.transaction(async (tx) => {
    await assertPriceListExists(tx, values.priceListId);
    await assertDocNumberIsFree(tx, values.docNumber, null);
    await assertNotSecondGeneric(tx, values, null);

    const [created] = await tx.insert(customers).values(values).returning({ id: customers.id });
    if (!created) throw new Error("Customer insert returned no row");

    await writeAudit(tx, actor, {
      entity: "customers",
      entityId: created.id,
      action: "create",
      data: values,
    });
    return created;
  });
}

/**
 * Updates the editable fields (never `credit_limit`, DECISIONES 16). Customers are not
 * deleted: `active: false` deactivates. The generic customer keeps its name, lack of document
 * and VAT condition, and cannot be deactivated. Writes one audit row with the changed fields
 * (none when nothing changed).
 */
export async function updateCustomer(
  db: Db,
  id: number,
  input: CustomerInput,
  actor: Actor,
): Promise<{ id: number }> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(customers).where(eq(customers.id, id)).for("update");
    if (!current) throw new DomainError("customer_not_found");

    const values = normalizeInput(input, { active: current.active });

    if (isGenericCustomer(current)) {
      const stillGeneric =
        isGenericCustomer(values) && values.vatCondition === current.vatCondition && values.active;
      if (!stillGeneric) throw new DomainError("generic_customer_protected");
    } else {
      await assertNotSecondGeneric(tx, values, id);
    }
    if (values.priceListId !== current.priceListId) {
      await assertPriceListExists(tx, values.priceListId);
    }
    // Only when the document changes: a customer imported with a repeated document can
    // still be edited.
    if (values.docNumber !== current.docNumber) {
      await assertDocNumberIsFree(tx, values.docNumber, id);
    }

    const changes = diffFields<CustomerValues>(current, values);
    if (Object.keys(changes).length === 0) return { id };

    await tx.update(customers).set(values).where(eq(customers.id, id));
    await writeAudit(tx, actor, {
      entity: "customers",
      entityId: id,
      action: "update",
      data: { changes },
    });
    return { id };
  });
}
