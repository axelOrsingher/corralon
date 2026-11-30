import { pgEnum } from "drizzle-orm/pg-core";

// The literals live in src/domain/types.ts: that file is the single source for the pg enums
// and for the TypeScript unions. Relative import (no "@/") so drizzle-kit can load the schema.
import {
  ARCA_ENVIRONMENTS,
  AUTHORIZATION_OUTCOMES,
  AUTHORIZER_KINDS,
  AUTHORIZATION_VERIFICATIONS,
  CUSTOMER_DOC_TYPES,
  DOCUMENT_LETTERS,
  DOCUMENT_STATUSES,
  DOCUMENT_TYPES,
  MONOTAX_INVOICE_LETTERS,
  PAYMENT_METHODS,
  PAYMENT_TERMS,
  PRICE_HISTORY_SOURCES,
  PRICE_LIST_TYPES,
  STOCK_MOVEMENT_REASONS,
  USER_ROLES,
  VAT_CONDITIONS,
} from "../../../domain/types";

export const userRole = pgEnum("user_role", USER_ROLES);

export const vatCondition = pgEnum("vat_condition", VAT_CONDITIONS);

/** Letter used when invoicing a monotax customer (docs/DECISIONES.md, decision 19). */
export const monotaxInvoiceLetter = pgEnum("monotax_invoice_letter", MONOTAX_INVOICE_LETTERS);

export const customerDocType = pgEnum("customer_doc_type", CUSTOMER_DOC_TYPES);

export const priceListType = pgEnum("price_list_type", PRICE_LIST_TYPES);

export const priceChangeSource = pgEnum("price_change_source", PRICE_HISTORY_SOURCES);

export const documentType = pgEnum("document_type", DOCUMENT_TYPES);

/** A and B are fiscal letters; X is used by internal, non-fiscal documents. */
export const documentLetter = pgEnum("document_letter", DOCUMENT_LETTERS);

export const documentStatus = pgEnum("document_status", DOCUMENT_STATUSES);

export const stockMovementReason = pgEnum("stock_movement_reason", STOCK_MOVEMENT_REASONS);

export const paymentMethod = pgEnum("payment_method", PAYMENT_METHODS);

export const paymentTerm = pgEnum("payment_term", PAYMENT_TERMS);

export const authorizationOutcome = pgEnum("authorization_outcome", AUTHORIZATION_OUTCOMES);

export const authorizationVerification = pgEnum(
  "authorization_verification",
  AUTHORIZATION_VERIFICATIONS,
);

/** Which authorizer made an attempt (T17, DECISIONES 65). */
export const authorizerKind = pgEnum("authorizer_kind", AUTHORIZER_KINDS);

export const arcaEnvironment = pgEnum("arca_environment", ARCA_ENVIRONMENTS);
