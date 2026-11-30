import { es, t } from "@/i18n/es";

/**
 * How the detail screen shows the ARCA attempts log (T14). Rows are classified from their
 * structured fields; the only free text read is `detail`, whose format the fiscal core writes
 * (`insertRecheck`: "recheck of attempt <id>: ...", `recordProcessingFailure`:
 * "processing_failed: ..."). That text is English and technical: it is never printed, only
 * mapped to a Spanish sentence here.
 */

/** The fields of an attempt this needs (`AuthorizationAttempt`). */
export interface AttemptFields {
  outcome: "sent" | "authorized" | "rejected" | "unavailable" | "not_sent";
  unavailableReason: string | null;
  detail: string | null;
}

export type AttemptKind =
  /** A request sent to ARCA (or that could not be sent): the main table. */
  | { kind: "send" }
  /** A second lookup of an earlier attempt's number: nothing was sent. */
  | { kind: "recheck"; attemptId: number | null }
  /** Our processing failed after the document was saved. */
  | { kind: "processing_failure" };

const RECHECK = /^recheck of attempt (\d+)\b/;
/** Same value as `PROCESSING_FAILURE_DETAIL` (src/server/services/documents/fiscal.ts). */
const PROCESSING_FAILURE = "processing_failed";

export function attemptKind(attempt: AttemptFields): AttemptKind {
  const detail = attempt.detail ?? "";
  // A re-check row is always written as `unavailable` with the re-checked number.
  if (attempt.outcome === "unavailable") {
    const match = RECHECK.exec(detail);
    if (match !== null) return { kind: "recheck", attemptId: Number(match[1]) };
    if (detail.startsWith("recheck")) return { kind: "recheck", attemptId: null };
  }
  // A processing failure is `not_sent` without an ARCA reason.
  if (attempt.outcome === "not_sent" && attempt.unavailableReason === null && detail.startsWith(PROCESSING_FAILURE)) {
    return { kind: "processing_failure" };
  }
  return { kind: "send" };
}

export function isTechnicalAttempt(attempt: AttemptFields): boolean {
  return attemptKind(attempt).kind !== "send";
}

/** Spanish sentence for a technical row (never its raw `detail`). */
export function attemptKindText(kind: AttemptKind): string | null {
  switch (kind.kind) {
    case "send":
      return null;
    case "recheck":
      return kind.attemptId === null
        ? t("documents.attempts.kinds.recheckUnknown")
        : t("documents.attempts.kinds.recheck", { attempt: kind.attemptId });
    case "processing_failure":
      return t("documents.attempts.kinds.processingFailure");
  }
}

/** Spanish text of an `UnavailableReason`; a value this version does not know gets a generic one. */
export function unavailableReasonText(reason: string): string {
  const reasons = es.arca.unavailableReasons as Record<string, string>;
  return reasons[reason] ?? t("documents.attempts.unknownReason");
}
