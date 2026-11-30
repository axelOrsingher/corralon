import { and, asc, eq, sql } from "drizzle-orm";

import type { MockAuthorizerStore, MockReservation, MockSequenceState } from "@/server/arca/mock";
import { isArcaVoucherType } from "@/server/arca/codes";
import type { VoucherKey, VoucherLookup } from "@/server/arca/types";
import { arcaMockSequences, arcaMockVouchers } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

/**
 * `MockAuthorizerStore` kept in the database (tables `arca_mock_sequences` and
 * `arca_mock_vouchers`, migration 0003): ARCA's side of the world for the demo, so the mock
 * numbers like ARCA across restarts and `queryVoucher` finds what it authorized even when our
 * side lost the answer. It never reads `documents` (docs/ARCA.md, "Mock").
 *
 * `reserve` is one transaction that creates the sequence row if missing, locks it
 * (`SELECT ... FOR UPDATE`), runs `work` and commits the voucher together with the new last
 * number and date; a throw in `work` rolls everything back.
 */
export interface DbMockAuthorizerStore extends MockAuthorizerStore {
  /** Every voucher the mock authorized, by key and number (tests, admin). */
  listVouchers(): Promise<VoucherLookup[]>;
}

function toLookup(row: typeof arcaMockVouchers.$inferSelect): VoucherLookup {
  if (!isArcaVoucherType(row.voucherType)) {
    throw new Error(`arca_mock_vouchers has an unknown voucher type ${row.voucherType}`);
  }
  return {
    voucherType: row.voucherType,
    pointOfSale: row.pointOfSale,
    number: row.number,
    issueDate: row.issueDate,
    customerDocType: row.customerDocType,
    customerDocNumber: row.customerDocNumber,
    total: row.total,
    netTaxed: row.netTaxed,
    vat: row.vat,
    cae: row.cae,
    caeDueDate: row.caeDueDate,
  };
}

const sequenceWhere = (key: VoucherKey) =>
  and(
    eq(arcaMockSequences.pointOfSale, key.pointOfSale),
    eq(arcaMockSequences.voucherType, key.voucherType),
  );

export function createDbMockStore(db: Db): DbMockAuthorizerStore {
  return {
    async getSequence(key) {
      const [row] = await db
        .select({ lastNumber: arcaMockSequences.lastNumber, lastIssueDate: arcaMockSequences.lastIssueDate })
        .from(arcaMockSequences)
        .where(sequenceWhere(key));
      return row ?? { lastNumber: 0, lastIssueDate: null };
    },

    async getVoucher(key) {
      const [row] = await db
        .select()
        .from(arcaMockVouchers)
        .where(
          and(
            eq(arcaMockVouchers.pointOfSale, key.pointOfSale),
            eq(arcaMockVouchers.voucherType, key.voucherType),
            eq(arcaMockVouchers.number, key.number),
          ),
        );
      return row === undefined ? null : toLookup(row);
    },

    async listVouchers() {
      const rows = await db
        .select()
        .from(arcaMockVouchers)
        .orderBy(
          asc(arcaMockVouchers.pointOfSale),
          asc(arcaMockVouchers.voucherType),
          asc(arcaMockVouchers.number),
        );
      return rows.map(toLookup);
    },

    reserve<T>(key: VoucherKey, work: (reservation: MockReservation) => Promise<T>): Promise<T> {
      return db.transaction(async (tx) => {
        await tx
          .insert(arcaMockSequences)
          .values({ pointOfSale: key.pointOfSale, voucherType: key.voucherType, lastNumber: 0 })
          .onConflictDoNothing();
        const [row] = await tx
          .select({ lastNumber: arcaMockSequences.lastNumber, lastIssueDate: arcaMockSequences.lastIssueDate })
          .from(arcaMockSequences)
          .where(sequenceWhere(key))
          .for("update");
        if (row === undefined) throw new Error("arca_mock_sequences row missing after upsert");
        const sequence: MockSequenceState = { ...row };
        let saved = false;
        return work({
          sequence,
          save: async (voucher) => {
            if (saved) throw new Error("MockReservation.save called twice");
            if (
              voucher.pointOfSale !== key.pointOfSale ||
              voucher.voucherType !== key.voucherType ||
              voucher.number !== sequence.lastNumber + 1
            ) {
              throw new Error(
                `MockReservation.save: voucher ${voucher.pointOfSale}:${voucher.voucherType}:${voucher.number} does not follow ${key.pointOfSale}:${key.voucherType}:${sequence.lastNumber}`,
              );
            }
            saved = true;
            await tx.insert(arcaMockVouchers).values({ ...voucher });
            await tx
              .update(arcaMockSequences)
              .set({
                lastNumber: sql`${arcaMockSequences.lastNumber} + 1`,
                lastIssueDate: voucher.issueDate,
              })
              .where(sequenceWhere(key));
          },
        });
      });
    },
  };
}
