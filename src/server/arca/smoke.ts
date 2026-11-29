/**
 * First calls against ARCA HOMOLOGATION from the terminal (docs/ARCA.md, "Primera prueba"):
 *
 *   pnpm exec tsx --conditions=react-server src/server/arca/smoke.ts [pointOfSale] [--authorize]
 *
 * 1. FEDummy (no ticket), 2. WSAA login + FECompUltimoAutorizado for invoice B, and with
 * `--authorize` 3. requests a CAE for a $121 invoice B to an anonymous final consumer.
 * Refuses to run against production. `--conditions=react-server` makes `server-only` a no-op.
 * Developer tool: prints in English, not part of the app.
 */
import "dotenv/config";

import { calculateDocumentTotals } from "@/domain/totals";
import { getArcaEnv } from "@/server/env";

import { createInvoiceAuthorizer } from "./index";
import { RealInvoiceAuthorizer } from "./real";
import { buildAuthorizationRequest } from "./request";

async function main() {
  const args = process.argv.slice(2);
  const pointOfSale = Number(args.find((arg) => /^\d+$/.test(arg)) ?? "1");
  const env = getArcaEnv();
  if (env.mode !== "real") throw new Error("Set ARCA_MODE=real (and the ARCA_* variables) first.");
  if (env.environment !== "homologation") throw new Error("The smoke test only runs against homologation.");

  const authorizer = createInvoiceAuthorizer(env);
  if (!(authorizer instanceof RealInvoiceAuthorizer)) throw new Error("Expected the real authorizer");

  console.log("FEDummy:", await authorizer.health());
  const key = { pointOfSale, voucherType: 6 } as const;
  const last = await authorizer.getLastAuthorizedNumber(key);
  console.log(`Last authorized invoice B at point of sale ${pointOfSale}: ${last}`);

  if (args.includes("--authorize")) {
    const issueDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(
      new Date(),
    );
    const request = buildAuthorizationRequest({
      kind: "invoice",
      letter: "B",
      pointOfSale,
      number: last + 1,
      issueDate,
      customer: { vatCondition: "final_consumer", docType: null, docNumber: null },
      totals: calculateDocumentTotals([{ quantity: "1", unitPrice: "100.00", vatRate: "21" }]),
    });
    console.log("FECAESolicitar:", JSON.stringify(await authorizer.authorize(request), null, 2));
    console.log("FECompConsultar:", await authorizer.queryVoucher({ ...key, number: last + 1 }));
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
