import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDocNumber } from "@/domain/customer";
import { formatMoney, toDecimal } from "@/domain/money";
import type { AccountPosition } from "@/domain/payments";
import { t } from "@/i18n/es";
import { firstValue, parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accountPositionsOf, listCustomersWithBalance } from "@/server/services/accounts";
import { listCustomers } from "@/server/services/customers";

import { ACCOUNT_BASE_PATH, accountPath } from "./paths";

interface Row {
  id: number;
  legalName: string;
  docType: "cuit" | "dni" | null;
  docNumber: string | null;
  active: boolean;
  balance: string;
}

function BalanceCell({ balance }: { balance: string }) {
  const value = toDecimal(balance);
  return (
    <TableCell
      className={
        value.isZero()
          ? "text-right tabular-nums text-muted-foreground"
          : value.isNegative()
            ? "text-right font-medium tabular-nums text-emerald-700"
            : "text-right font-medium tabular-nums"
      }
    >
      {formatMoney(balance)}
    </TableCell>
  );
}

function AmountCell({ value }: { value: string | undefined }) {
  const zero = value === undefined || toDecimal(value).isZero();
  return (
    <TableCell className={zero ? "text-right tabular-nums text-muted-foreground" : "text-right tabular-nums"}>
      {zero ? "—" : formatMoney(value)}
    </TableCell>
  );
}

function CustomersTable({
  rows,
  positions,
}: {
  rows: readonly Row[];
  positions: ReadonlyMap<number, AccountPosition>;
}) {
  return (
    <div className="rounded-xl ring-1 ring-foreground/10">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("account.columns.customer")}</TableHead>
            <TableHead>{t("account.columns.document")}</TableHead>
            <TableHead className="text-right">{t("account.columns.openTotal")}</TableHead>
            <TableHead className="text-right">{t("account.columns.customerCredit")}</TableHead>
            <TableHead className="text-right">{t("account.columns.undocumentedDebt")}</TableHead>
            <TableHead className="text-right">{t("account.columns.balance")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell className="max-w-96 whitespace-normal">
                <Link href={accountPath(row.id)} className="font-medium underline-offset-4 hover:underline">
                  {row.legalName}
                </Link>
                {row.active ? null : (
                  <Badge variant="outline" className="ml-2">
                    {t("customers.inactive")}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="tabular-nums">
                {row.docNumber ? formatDocNumber(row.docType, row.docNumber) : t("customers.noValue")}
              </TableCell>
              <AmountCell value={positions.get(row.id)?.openTotal} />
              <AmountCell value={positions.get(row.id)?.customerCredit} />
              <AmountCell value={positions.get(row.id)?.undocumentedDebt} />
              <BalanceCell balance={row.balance} />
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * Current account: pick a customer (search) or one of the customers with a balance. The
 * customer page links here with `?cliente=<id>`, which goes straight to that account.
 */
export default async function CounterCurrentAccountPage({
  searchParams,
}: PageProps<"/mostrador/cuenta-corriente">) {
  await requireArea("counter");

  const params = await searchParams;
  const customerId = parseRouteId(firstValue(params.cliente));
  if (customerId !== null) redirect(accountPath(customerId));

  const query = firstValue(params.q).trim().slice(0, 100);
  const db = getDb();
  const rows: Row[] = query
    ? (await listCustomers(db, { query, status: "all", pageSize: 50 })).rows
    : await listCustomersWithBalance(db, { limit: 50 });
  const positions = await accountPositionsOf(db, rows);

  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("account.title")}</h1>

      <Form key={query} action={ACCOUNT_BASE_PATH} className="flex flex-wrap items-center gap-2" role="search">
        <Input
          name="q"
          type="search"
          defaultValue={query}
          placeholder={t("account.search.placeholder")}
          aria-label={t("account.search.label")}
          autoFocus
          autoComplete="off"
          className="h-9 min-w-0 flex-1 basis-64"
        />
        <Button type="submit" variant="outline" size="lg">
          {t("account.search.submit")}
        </Button>
      </Form>

      {query ? null : (
        <div>
          <h2 className="text-lg font-semibold">{t("account.search.debtorsTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("account.search.hint")}</p>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">{t("account.search.empty")}</p>
      ) : (
        <CustomersTable rows={rows} positions={positions} />
      )}
    </main>
  );
}
