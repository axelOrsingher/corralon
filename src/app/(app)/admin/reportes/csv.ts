import {
  AGING_BUCKETS,
  csvDate,
  csvFileName,
  csvMoney,
  csvPercentage,
  csvQuantity,
  csvText,
  toCsv,
} from "@/domain/reports";
import { es, t } from "@/i18n/es";
import type { Db } from "@/server/db/types";
import {
  type DebtorsReport,
  type SalesFilters,
  type SalesGroupRow,
  getSalesByArticle,
  getSalesByCategory,
  getSalesByCustomer,
  getSalesByDay,
  getSalesByPaymentTerm,
  getSalesByUser,
} from "@/server/services/reports";

import type { SalesCsvTable } from "./paths";

// CSV files of the reports (T20): same data and filters as the screen, formatted for Excel in
// es-AR (`toCsv`: `;`, comma decimals, UTF-8 with BOM).

export interface CsvFile {
  fileName: string;
  body: string;
}

const FILE_NAMES: Record<SalesCsvTable, string> = {
  dias: "ventas-por-dia",
  articulos: "ventas-por-articulo",
  rubros: "ventas-por-rubro",
  clientes: "ventas-por-cliente",
  formas: "ventas-por-forma-de-pago",
  vendedores: "ventas-por-vendedor",
};

type SalesColumn = keyof typeof es.reports.sales.columns;
type DebtorColumn = keyof typeof es.reports.debtors.columns;
const col = (key: SalesColumn) => t(`reports.sales.columns.${key}`);
const column = (key: DebtorColumn) => t(`reports.debtors.columns.${key}`);

const GROUP_HEADER = [col("net"), col("vat"), col("total"), col("invoices"), col("creditNotes"), col("share")];

function groupCells(row: SalesGroupRow): string[] {
  return [
    csvMoney(row.net),
    csvMoney(row.vat),
    csvMoney(row.total),
    String(row.invoiceCount),
    String(row.creditNoteCount),
    csvPercentage(row.share),
  ];
}

/** One table of the sales report as CSV, every row (no top N, no page). */
export async function salesCsv(db: Db, table: SalesCsvTable, filters: SalesFilters): Promise<CsvFile> {
  const fileName = csvFileName(FILE_NAMES[table], filters);
  switch (table) {
    case "dias": {
      const rows = await getSalesByDay(db, filters);
      return {
        fileName,
        body: toCsv(
          [col("date"), col("net"), col("vat"), col("total"), col("invoices"), col("creditNotes")],
          rows.map((row) => [
            csvDate(row.date),
            csvMoney(row.net),
            csvMoney(row.vat),
            csvMoney(row.total),
            String(row.invoiceCount),
            String(row.creditNoteCount),
          ]),
        ),
      };
    }
    case "articulos": {
      const report = await getSalesByArticle(db, filters, { pageSize: null });
      return {
        fileName,
        body: toCsv(
          [col("code"), col("description"), col("unit"), col("quantity"), col("net"), col("share")],
          report.rows.map((row) => [
            csvText(row.code),
            csvText(row.description),
            csvText(row.unit),
            csvQuantity(row.quantity),
            csvMoney(row.net),
            csvPercentage(row.share),
          ]),
        ),
      };
    }
    case "rubros": {
      const rows = await getSalesByCategory(db, filters);
      return {
        fileName,
        body: toCsv(
          [col("category"), col("net"), col("share")],
          rows.map((row) => [
            csvText(row.label ?? t("reports.sales.noCategory")),
            csvMoney(row.net),
            csvPercentage(row.share),
          ]),
        ),
      };
    }
    case "clientes": {
      const report = await getSalesByCustomer(db, filters, { limit: null });
      return {
        fileName,
        body: toCsv(
          [col("customerId"), col("customer"), ...GROUP_HEADER],
          report.rows.map((row) => [String(row.customerId), csvText(row.legalName), ...groupCells(row)]),
        ),
      };
    }
    case "formas": {
      const rows = await getSalesByPaymentTerm(db, filters);
      return {
        fileName,
        body: toCsv(
          [col("paymentTerm"), ...GROUP_HEADER],
          rows.map((row) => [
            row.paymentTerm === null ? t("reports.sales.noPaymentTerm") : t(`arca.paymentTerms.${row.paymentTerm}`),
            ...groupCells(row),
          ]),
        ),
      };
    }
    case "vendedores": {
      const rows = await getSalesByUser(db, filters);
      return {
        fileName,
        body: toCsv(
          [col("user"), ...GROUP_HEADER],
          rows.map((row) => [csvText(row.name), ...groupCells(row)]),
        ),
      };
    }
  }
}

/** The debtors report as CSV (the rows shown, with the same filters and order). */
export function debtorsCsv(report: DebtorsReport): CsvFile {
  return {
    fileName: csvFileName(`deudores_${report.today}`),
    body: toCsv(
      [
        t("reports.sales.columns.customerId"),
        column("customer"),
        column("phone"),
        column("balance"),
        column("openTotal"),
        column("customerCredit"),
        column("undocumentedDebt"),
        ...AGING_BUCKETS.map((bucket) => t(`reports.debtors.buckets.${bucket}`)),
        column("oldestDate"),
        column("oldestDays"),
        column("lastPayment"),
      ],
      report.rows.map((row) => [
        String(row.customerId),
        csvText(row.legalName),
        csvText(row.phone),
        csvMoney(row.balance),
        csvMoney(row.openTotal),
        csvMoney(row.customerCredit),
        csvMoney(row.undocumentedDebt),
        ...AGING_BUCKETS.map((bucket) => csvMoney(row.aging[bucket])),
        csvDate(row.oldestOpenDate),
        row.oldestOpenDays === null ? "" : String(row.oldestOpenDays),
        csvDate(row.lastPaymentDate),
      ]),
    ),
  };
}

export function csvResponse(file: CsvFile): Response {
  return new Response(file.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${file.fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
