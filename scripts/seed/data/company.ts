import type { MonotaxInvoiceLetter, VatCondition } from "../../../src/domain";

import { buildCuit } from "./tax-id";
import type {
  PriceListSeed,
  SupplierIncreaseSeed,
  SupplierSeed,
  UnitSeed,
  UserSeed,
} from "./types";

// Everything here is fictional demo data.

export const COMPANY: {
  legalName: string;
  taxId: string;
  vatCondition: VatCondition;
  arcaPointOfSale: number;
  monotaxInvoiceLetter: MonotaxInvoiceLetter;
  address: string;
  grossIncomeNumber: string;
  activityStartDate: string;
} = {
  legalName: "Corralón Las Sierras S.A.",
  taxId: buildCuit("30", "71583246"),
  vatCondition: "vat_registered",
  arcaPointOfSale: 3,
  monotaxInvoiceLetter: "A",
  address: "Av. Juan B. Justo 1450, Tandil (7000), Buenos Aires",
  // In the Province of Buenos Aires (ARBA) the gross income number is the CUIT.
  grossIncomeNumber: buildCuit("30", "71583246"),
  activityStartDate: "2009-03-02",
};

/** Password of every demo user. */
export const DEMO_PASSWORD = "demo1234";

/** The first user must be the admin: price history and imports are recorded under it. */
export const USERS: readonly UserSeed[] = [
  { name: "Laura Benítez", email: "admin@corralon.test", role: "admin" },
  { name: "Martín Sosa", email: "mostrador@corralon.test", role: "counter" },
  { name: "Daniel Ruiz", email: "deposito@corralon.test", role: "warehouse" },
];

export const UNITS: readonly UnitSeed[] = [
  { code: "u", name: "Unidad" },
  { code: "bag", name: "Bolsa" },
  { code: "m3", name: "Metro cúbico" },
  { code: "m2", name: "Metro cuadrado" },
  { code: "m", name: "Metro" },
  { code: "kg", name: "Kilogramo" },
  { code: "bar", name: "Barra" },
  { code: "l", name: "Litro" },
];

export const SUPPLIERS: readonly SupplierSeed[] = [
  {
    key: "materiales",
    codePrefix: "MC-",
    legalName: "Distribuidora Materiales del Centro S.A.",
    taxId: buildCuit("30", "70812345"),
    phone: "0249 442-3100",
    email: "ventas@materialesdelcentro.example.com",
  },
  {
    key: "canteras",
    codePrefix: "SA-",
    legalName: "Canteras y Ladrillos Sierra Alta S.R.L.",
    taxId: buildCuit("30", "68934120"),
    phone: "0249 443-5820",
    email: "pedidos@sierraalta.example.com",
  },
  {
    key: "aceros",
    codePrefix: "AP-",
    legalName: "Aceros y Chapas Pampeanos S.A.",
    taxId: buildCuit("33", "70945618"),
    phone: "011 4555-0142",
    email: "comercial@acerospampeanos.example.com",
  },
  {
    key: "sanitarios",
    codePrefix: "MS-",
    legalName: "Sanitarios y Ferretería Mayorista del Sur S.R.L.",
    taxId: buildCuit("30", "71204957"),
    phone: "0223 555-0187",
    email: "ventas@mayoristadelsur.example.com",
  },
  {
    key: "pinturas",
    codePrefix: "TP-",
    legalName: "Pinturas y Revestimientos Tandilia S.A.",
    taxId: buildCuit("30", "69451782"),
    phone: "0249 444-7265",
    email: "administracion@tandiliapinturas.example.com",
  },
];

/** The first list is the default one (cash sales and the generic final consumer). */
export const PRICE_LISTS: readonly PriceListSeed[] = [
  { key: "cash", name: "Contado", margin: "35.00" },
  { key: "account", name: "Cuenta corriente", margin: "45.00" },
  { key: "wholesale", name: "Mayorista / Constructores", margin: "25.00" },
];

/** Days before "now" of the first load of costs and prices (one import per supplier). */
export const INITIAL_LOAD_DAYS_AGO = 150;

/** Supplier lists re-imported after the first load: every cost of that supplier went up. */
export const SUPPLIER_INCREASES: readonly SupplierIncreaseSeed[] = [
  { supplier: "aceros", daysAgo: 95, pct: "6.5", fileName: "lista-aceros-pampeanos.xlsx" },
  { supplier: "materiales", daysAgo: 78, pct: "4", fileName: "lista-materiales-del-centro.xlsx" },
];

/**
 * Manual cost changes typed by the admin on a pseudo-random subset of articles.
 * Everything stays more than 60 days old so T19 can place documents in the last 60 days.
 */
export const MANUAL_INCREASE = {
  daysAgo: 62,
  /** Share of the articles that got a manual increase. */
  share: 0.15,
  /** Percent increases to pick from. */
  pcts: ["3", "4.5", "5", "7.5", "8", "10", "12"],
} as const;
