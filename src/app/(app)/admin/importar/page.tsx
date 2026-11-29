import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/domain/dates";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listSupplierOptions } from "@/server/services/catalog";
import { type ImportHistoryEntry, listImportHistory } from "@/server/services/imports";

import { ImportWizard } from "./import-wizard";

function resultText(entry: ImportHistoryEntry): string {
  if (entry.counts === null) return t("importer.history.noDetail", { total: entry.total });
  const text = t("importer.history.counts", { total: entry.total, ...entry.counts });
  return entry.counts.unmatched > 0
    ? `${text}${t("importer.history.unmatched", { unmatched: entry.counts.unmatched })}`
    : text;
}

export default async function AdminImportPage() {
  await requireArea("admin");

  const db = getDb();
  const [suppliers, history] = await Promise.all([listSupplierOptions(db), listImportHistory(db)]);
  const empty = <span className="text-muted-foreground">{t("importer.history.noValue")}</span>;

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("importer.title")}</h1>
        <p className="text-muted-foreground">{t("importer.description")}</p>
      </header>

      <ImportWizard suppliers={suppliers} />

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("importer.history.title")}</h2>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("importer.history.empty")}</p>
        ) : (
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("importer.history.columns.date")}</TableHead>
                  <TableHead>{t("importer.history.columns.kind")}</TableHead>
                  <TableHead>{t("importer.history.columns.file")}</TableHead>
                  <TableHead>{t("importer.history.columns.user")}</TableHead>
                  <TableHead>{t("importer.history.columns.result")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((entry) => (
                  <TableRow key={entry.key} className="align-top">
                    <TableCell className="tabular-nums">{formatDateTime(entry.date)}</TableCell>
                    <TableCell className="whitespace-normal">
                      <div>{t(`import.kinds.${entry.kind}`)}</div>
                      {entry.supplierName ? (
                        <div className="text-xs text-muted-foreground">{entry.supplierName}</div>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-w-64 truncate" title={entry.fileName}>
                      {entry.fileName || empty}
                    </TableCell>
                    <TableCell>{entry.userName ?? empty}</TableCell>
                    <TableCell className="whitespace-normal text-sm">{resultText(entry)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </main>
  );
}
