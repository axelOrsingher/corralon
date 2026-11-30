import { and, asc, desc, eq, lt, or, sql } from "drizzle-orm";

import { isDemoAuthorization } from "@/domain/document-pdf";
import {
  type ArcaEnvironmentKind,
  type AuthorizerKind,
  type FiscalDocumentType,
  isFiscalDocumentType,
} from "@/domain/types";
import { arcaVoucherType } from "@/server/arca/codes";
import type { AuthorizationRequest } from "@/server/arca/types";
import {
  arcaMockVouchers,
  articles,
  documentAuthorizationAttempts,
  stockpileMovements,
  units,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";
import { getArcaEnv } from "@/server/env";
import { getCompanySettings } from "@/server/services/company";
import type { DocumentDetail } from "@/server/services/documents";

import { toPrintableDocument, type AuthorizedVoucher } from "./printable";
import type { PrintableDocument, PrintableStockpileBalance } from "./types";

/**
 * Read-only queries the PDF needs beyond `getDocument` (T15): what ARCA authorized and who
 * authorized it. Kept here so the documents service does not grow for the printout.
 */

/**
 * The request of the attempt that got the document's CAE (`outcome = authorized`, or an unknown
 * one that a later query adopted, `verification = ours`), preferring the one with the same CAE.
 * Null when the document has no such attempt.
 */
export async function getAuthorizedVoucher(
  db: Db,
  document: Pick<DocumentDetail, "id" | "cae">,
): Promise<AuthorizedVoucher | null> {
  return (await getAuthorizedAttempt(db, document))?.voucher ?? null;
}

/** The authorized attempt (see `getAuthorizedVoucher`) with who made it (migration 0005). */
export interface AuthorizedAttempt {
  voucher: AuthorizedVoucher;
  /** Null on attempts written before migration 0005: the DEMO mark is inferred then. */
  recorded: { authorizer: AuthorizerKind; environment: ArcaEnvironmentKind | null } | null;
}

export async function getAuthorizedAttempt(
  db: Db,
  document: Pick<DocumentDetail, "id" | "cae">,
): Promise<AuthorizedAttempt | null> {
  const rows = await db
    .select({
      request: documentAuthorizationAttempts.request,
      cae: documentAuthorizationAttempts.cae,
      authorizer: documentAuthorizationAttempts.authorizer,
      environment: documentAuthorizationAttempts.environment,
    })
    .from(documentAuthorizationAttempts)
    .where(
      and(
        eq(documentAuthorizationAttempts.documentId, document.id),
        or(
          eq(documentAuthorizationAttempts.outcome, "authorized"),
          eq(documentAuthorizationAttempts.verification, "ours"),
        ),
      ),
    )
    .orderBy(desc(documentAuthorizationAttempts.id));
  const row = rows.find((attempt) => attempt.cae === document.cae) ?? rows[0];
  if (row === undefined || row.request === null) return null;
  return {
    voucher: row.request as AuthorizationRequest,
    recorded:
      row.authorizer === null ? null : { authorizer: row.authorizer, environment: row.environment },
  };
}

/**
 * Whether the mock authorizer (demo) issued this CAE: the voucher is in its store
 * (`arca_mock_vouchers`) with the same number and CAE.
 */
export async function isIssuedByMock(
  db: Db,
  voucher: { pointOfSale: number; voucherType: number; number: number; cae: string },
): Promise<boolean> {
  const rows = await db
    .select({ cae: arcaMockVouchers.cae })
    .from(arcaMockVouchers)
    .where(
      and(
        eq(arcaMockVouchers.pointOfSale, voucher.pointOfSale),
        eq(arcaMockVouchers.voucherType, voucher.voucherType),
        eq(arcaMockVouchers.number, voucher.number),
        eq(arcaMockVouchers.cae, voucher.cae),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export interface BuildDocumentPdfOptions {
  /** Default: `getArcaEnv().environment` (`ARCA_ENV`). */
  realEnvironment?: "homologation" | "production";
}

/**
 * The printable data of a document as the PDF route serves it: company settings, the voucher
 * as authorized (QR and the customer's fiscal identity) and the DEMO mark decided by who
 * authorized it (`isDemoAuthorization`), not by today's `ARCA_MODE`. Throws
 * `DocumentPdfError` like `toPrintableDocument`.
 */
export async function buildDocumentPdf(
  db: Db,
  document: DocumentDetail,
  options: BuildDocumentPdfOptions = {},
): Promise<PrintableDocument> {
  const company = await getCompanySettings(db);
  const fiscal =
    isFiscalDocumentType(document.type) &&
    document.status === "authorized" &&
    document.cae !== null &&
    document.number !== null &&
    (document.letter === "A" || document.letter === "B");
  if (!fiscal) {
    const printable = toPrintableDocument(document, company, { demo: false });
    if (document.type === "delivery_note" && document.isStockpile && document.status === "issued") {
      printable.stockpileBalance = await stockpileBalanceAfter(db, document.id, document.customer.id);
    }
    return printable;
  }

  const attempt = await getAuthorizedAttempt(db, document);
  const voucher = attempt?.voucher ?? null;
  const issuedByMock = await isIssuedByMock(db, {
    pointOfSale: voucher?.pointOfSale ?? document.pointOfSale,
    voucherType:
      voucher?.voucherType ??
      arcaVoucherType(document.type as FiscalDocumentType, document.letter as "A" | "B"),
    number: voucher?.number ?? document.number!,
    cae: document.cae!,
  });
  const realEnvironment = options.realEnvironment ?? getArcaEnv().environment;
  return toPrintableDocument(document, company, {
    demo: isDemoAuthorization({ issuedByMock, realEnvironment, recorded: attempt?.recorded ?? null }),
    authorizedVoucher: voucher,
  });
}

/**
 * T17: per article of stockpile delivery `documentId`, what the customer still had pending right
 * after it (the running sum of `stockpile_movements` up to the delivery's own movement).
 */
export async function stockpileBalanceAfter(
  db: Db,
  documentId: number,
  customerId: number,
): Promise<PrintableStockpileBalance[]> {
  const rows = await db
    .select({
      code: articles.code,
      description: articles.description,
      unitCode: units.code,
      pending: sql<string>`(select sum(m.quantity)::numeric(18, 3)::text from ${stockpileMovements} m
        where m.customer_id = ${customerId} and m.article_id = ${stockpileMovements.articleId}
          and m.id <= ${stockpileMovements.id})`,
    })
    .from(stockpileMovements)
    .innerJoin(articles, eq(articles.id, stockpileMovements.articleId))
    .innerJoin(units, eq(units.id, articles.unitId))
    .where(and(eq(stockpileMovements.documentId, documentId), lt(stockpileMovements.quantity, "0")))
    .orderBy(asc(articles.code));
  return rows;
}
