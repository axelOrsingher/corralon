import { asc, desc, eq, inArray } from "drizzle-orm";

import type {
  AuthorizationOutcome,
  AuthorizationVerification,
  DocumentLetter,
  DocumentType,
} from "@/domain/types";
import type { ArcaMessage } from "@/server/arca/types";
import { customers, documentAuthorizationAttempts, documents, users } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

/** One attempt to authorize a fiscal document (`document_authorization_attempts`). */
export interface AuthorizationAttempt {
  id: number;
  documentId: number;
  pointOfSale: number;
  /** ARCA `CbteTipo`. */
  voucherType: number;
  /** Number asked for; null when nothing was sent (`not_sent`). */
  number: number | null;
  issueDate: string | null;
  outcome: AuthorizationOutcome;
  /** What a later `queryVoucher` said about an unknown outcome. */
  verification: AuthorizationVerification | null;
  /** `UnavailableReason` (texts in `es.arca.unavailableReasons`). */
  unavailableReason: string | null;
  /** Technical detail, for the admin. */
  detail: string | null;
  errors: ArcaMessage[];
  observations: ArcaMessage[];
  cae: string | null;
  userId: number | null;
  userName: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

const attemptColumns = {
  id: documentAuthorizationAttempts.id,
  documentId: documentAuthorizationAttempts.documentId,
  pointOfSale: documentAuthorizationAttempts.pointOfSale,
  voucherType: documentAuthorizationAttempts.voucherType,
  number: documentAuthorizationAttempts.number,
  issueDate: documentAuthorizationAttempts.issueDate,
  outcome: documentAuthorizationAttempts.outcome,
  verification: documentAuthorizationAttempts.verification,
  unavailableReason: documentAuthorizationAttempts.unavailableReason,
  detail: documentAuthorizationAttempts.detail,
  errors: documentAuthorizationAttempts.errors,
  observations: documentAuthorizationAttempts.observations,
  cae: documentAuthorizationAttempts.cae,
  userId: documentAuthorizationAttempts.userId,
  userName: users.name,
  createdAt: documentAuthorizationAttempts.createdAt,
  resolvedAt: documentAuthorizationAttempts.resolvedAt,
};

function attemptsQuery(db: Db) {
  return db
    .select(attemptColumns)
    .from(documentAuthorizationAttempts)
    .leftJoin(users, eq(users.id, documentAuthorizationAttempts.userId));
}

type AttemptQueryRow = Awaited<ReturnType<typeof attemptsQuery>>[number];

function toAttempt(row: AttemptQueryRow): AuthorizationAttempt {
  return {
    ...row,
    errors: (row.errors as ArcaMessage[] | null) ?? [],
    observations: (row.observations as ArcaMessage[] | null) ?? [],
  };
}

/** Every attempt to authorize a document, oldest first (why it is pending, or was rejected). */
export async function getAuthorizationAttempts(
  db: Db,
  documentId: number,
): Promise<AuthorizationAttempt[]> {
  const rows = await attemptsQuery(db)
    .where(eq(documentAuthorizationAttempts.documentId, documentId))
    .orderBy(asc(documentAuthorizationAttempts.id));
  return rows.map(toAttempt);
}

/** A fiscal document waiting for its CAE, with its last attempt. */
export interface PendingAuthorization {
  id: number;
  type: DocumentType;
  letter: DocumentLetter;
  pointOfSale: number;
  /** Number of the attempt whose answer is unknown; null when nothing was sent yet. */
  number: number | null;
  date: string;
  customerId: number;
  customerName: string;
  total: string;
  createdAt: Date;
  attemptCount: number;
  lastAttempt: AuthorizationAttempt | null;
}

/** Every `pending_cae` invoice and credit note, oldest first. */
export async function listPendingAuthorizations(db: Db): Promise<PendingAuthorization[]> {
  const rows = await db
    .select({
      id: documents.id,
      type: documents.type,
      letter: documents.letter,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      customerId: documents.customerId,
      customerName: customers.legalName,
      total: documents.total,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(eq(documents.status, "pending_cae"))
    .orderBy(asc(documents.id));
  if (rows.length === 0) return [];

  const attempts = await attemptsQuery(db)
    .where(
      inArray(
        documentAuthorizationAttempts.documentId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(desc(documentAuthorizationAttempts.id));
  const byDocument = new Map<number, AuthorizationAttempt[]>();
  for (const row of attempts) {
    const attempt = toAttempt(row);
    byDocument.set(attempt.documentId, [...(byDocument.get(attempt.documentId) ?? []), attempt]);
  }
  return rows.map((row) => {
    const own = byDocument.get(row.id) ?? [];
    return { ...row, attemptCount: own.length, lastAttempt: own[0] ?? null };
  });
}
