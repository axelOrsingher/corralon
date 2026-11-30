import "server-only";

import { getInvoiceAuthorizer } from "@/server/arca";
import type { InvoiceAuthorizer } from "@/server/arca/types";
import { getDb } from "@/server/db/client";
import { createDbMockStore } from "@/server/services/arca-mock-store";

/**
 * The authorizer server actions and pages hand to the invoicing services
 * (`issueInvoice`, `retryPendingInvoice`, `issueCreditNote`...): the one `ARCA_MODE` selects
 * (mock by default), with the mock's ARCA-side state kept in the database
 * (`arca_mock_sequences` / `arca_mock_vouchers`) so numbering and `queryVoucher` survive
 * restarts. One per process. Services never import this file: they take the authorizer as a
 * parameter, so tests and the seed pass `createMockAuthorizer` with failures injected.
 */
export function getAppInvoiceAuthorizer(): InvoiceAuthorizer {
  return getInvoiceAuthorizer({ mockStore: createDbMockStore(getDb()) });
}
