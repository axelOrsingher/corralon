// Scenario of the operations seed (T19): two months of a building-materials yard. Customers are
// named by their legal name in `customers.ts`, articles by their code in `articles/`. Texts that
// end up on documents (notes, references) are demo data in Spanish, like the rest of the seed.

/** How each customer with a current account behaves when paying. */
export type PayerProfile =
  /** Pays every invoice in full 10–20 days after it. */
  | "prompt"
  /** Every ~2 weeks pays part of what it owes, applied to the oldest invoices. */
  | "partial"
  /** Every ~2 weeks pays a round amount on account, without saying which invoices. */
  | "on_account"
  /** Stopped paying: accumulates overdue debt. */
  | "debtor";

export const PAYER_PROFILES: Readonly<Record<string, PayerProfile>> = {
  "Constructora Sierras del Tandil S.A.": "prompt",
  "Estudio Movediza Arquitectos S.R.L.": "prompt",
  "Ingeniería del Fuerte S.R.L.": "prompt",
  "Hormigones Villa Italia S.A.": "prompt",
  "Estancia Don Aurelio S.A.": "prompt",
  "Estudio Paz & Machado Arquitectura S.A.S.": "prompt",
  "Metalúrgica El Centinela S.A.": "prompt",
  "Marcela Beatriz Iriarte": "prompt",
  "Silvina Paola Etcheverry": "prompt",
  "Rubén Darío Altamirano": "prompt",
  "Gabriela Inés Lasarte": "prompt",
  "Asociación Cooperadora de la Escuela Primaria N.º 21": "prompt",
  "Desarrollos La Cascada S.A.": "partial",
  "Inmobiliaria y Constructora Calvario S.A.": "partial",
  "Jorge Luis Ramírez": "partial",
  "Matías Nicolás Goñi": "partial",
  "Claudio Ezequiel Lezcano": "on_account",
  "Ricardo Oscar Pagola": "on_account",
  "María Eugenia Recalde": "on_account",
  "Verónica Andrea Sarasola": "on_account",
  "Obras Civiles Tandilia S.R.L.": "debtor",
  "Vialterra Construcciones S.A.": "debtor",
  "Techos y Estructuras del Dique S.R.L.": "debtor",
  "Néstor Fabián Ochoa": "debtor",
  "Hugo Daniel Barrientos": "debtor",
  "Walter Omar Zubiaurre": "debtor",
  "Federico Agustín Loizaga": "debtor",
};

/** Customers that buy at the counter and pay at once (besides "Consumidor Final"). */
export const CASH_CUSTOMERS: readonly string[] = [
  "Alberto Mendizábal",
  "Norma Graciela Fuentes",
  "Susana Elvira Arrieta",
  "Diego Hernán Bustamante",
  "Carolina Soledad Ibarra",
  "Lucía Belén Marchetti",
  "Oscar Alfredo Tolosa",
  "Sebastián Ariel Coria",
  "Patricia Mónica Urrutia",
  "Gonzalo Martín Peralta",
  "Julián Ignacio Echeverría",
  "Tomás Benjamín Aguerre",
];

/**
 * Debt from before the system, loaded with the opening-balance import (undocumented debt),
 * dated before the 60-day window.
 */
export const OPENING_BALANCES: readonly { customer: string; amount: string; daysAgo: number }[] = [
  { customer: "Vialterra Construcciones S.A.", amount: "1850000.00", daysAgo: 110 },
  { customer: "Walter Omar Zubiaurre", amount: "420000.00", daysAgo: 80 },
];

/** The opening stock count is loaded this many days before "now" (the day before the window). */
export const OPENING_STOCK_DAYS_AGO = 60;
/**
 * Length of the window of operations in calendar days, today included: from today − 59 to
 * today, the same days as the reports' "últimos 60 días" preset.
 */
export const WINDOW_DAYS = 60;

/**
 * Counter tickets per day (before `scale`): walk-in customers that buy a few things and pay at
 * once. Weekdays [min, max]; Saturdays (short morning) fewer.
 */
export const TICKETS_PER_WEEKDAY: readonly [number, number] = [6, 14];
export const TICKETS_PER_SATURDAY: readonly [number, number] = [3, 6];
/** Share of the tickets that go to the generic "Consumidor Final" (the rest, DNI customers). */
export const TICKET_GENERIC_SHARE = 0.65;
/** Share of the tickets that are a bigger counter basket instead of a small one. */
export const TICKET_BIG_SHARE = 0.15;

/** A basket line: an article group (code prefix) and the quantity range per kind of buyer. */
export interface ArticlePool {
  prefix: string;
  /** 1-based positions in the group that are sold (pallets and rarities left out). */
  positions: readonly number[];
  /** Quantity for a counter customer. */
  small: readonly [number, number];
  /** Quantity for a builder or a construction company. */
  large: readonly [number, number];
  /** Quantities are multiples of this. Default 1. */
  step?: number;
}

/** "Obra gruesa": what builders buy by volume. */
export const HEAVY_POOLS: readonly ArticlePool[] = [
  { prefix: "CEM", positions: [1, 2, 3, 5, 6], small: [2, 10], large: [15, 60] },
  { prefix: "CAL", positions: [1, 2, 3], small: [2, 8], large: [10, 40] },
  { prefix: "ARG", positions: [1, 2, 3, 4], small: [1, 2], large: [3, 8] },
  { prefix: "ARB", positions: [1, 2, 3, 5], small: [1, 2], large: [2, 5] },
  { prefix: "LHU", positions: [1, 2, 3, 4, 5], small: [30, 200], large: [400, 1500], step: 10 },
  { prefix: "LCO", positions: [1, 3], small: [100, 400], large: [800, 2500], step: 50 },
  { prefix: "BLO", positions: [1, 2, 3, 4], small: [20, 100], large: [150, 600], step: 10 },
  { prefix: "HCC", positions: [1, 2, 3], small: [20, 60], large: [80, 240], step: 10 },
  { prefix: "VIG", positions: [1, 2, 3, 5, 6], small: [2, 8], large: [10, 30] },
  { prefix: "HIE", positions: [1, 2, 3, 5], small: [2, 12], large: [15, 70] },
  { prefix: "MAL", positions: [1, 2, 4, 5], small: [1, 4], large: [4, 15] },
  { prefix: "ALC", positions: [1, 6, 7, 8], small: [1, 5], large: [5, 25] },
  { prefix: "MOR", positions: [1, 2, 3, 4, 5], small: [2, 6], large: [8, 25] },
];

/** Finishes, plumbing, roofing, hardware: what everyone buys in smaller amounts. */
export const LIGHT_POOLS: readonly ArticlePool[] = [
  { prefix: "ADH", positions: [1, 2, 4, 5, 8], small: [1, 6], large: [8, 25] },
  { prefix: "ARS", positions: [1, 2, 3], small: [3, 15], large: [20, 50] },
  { prefix: "YES", positions: [1, 2], small: [1, 4], large: [5, 15] },
  { prefix: "AGC", positions: [1, 2, 3, 4], small: [1, 4], large: [6, 20] },
  { prefix: "AGA", positions: [1, 2, 3, 4, 5], small: [2, 8], large: [10, 30] },
  { prefix: "DEC", positions: [1, 2, 3, 4], small: [1, 4], large: [5, 15] },
  { prefix: "DEA", positions: [1, 2, 3, 4], small: [1, 6], large: [6, 20] },
  { prefix: "CHA", positions: [1, 2, 3], small: [2, 8], large: [10, 30] },
  { prefix: "TEA", positions: [1, 2, 3], small: [1, 4], large: [4, 12] },
  { prefix: "PLA", positions: [1, 2, 3], small: [2, 8], large: [8, 24] },
  { prefix: "PLP", positions: [1, 2, 3], small: [4, 12], large: [10, 30] },
  { prefix: "MEM", positions: [1, 2, 3], small: [1, 3], large: [3, 10] },
  { prefix: "HID", positions: [1, 2, 3], small: [1, 3], large: [3, 8] },
  { prefix: "LAT", positions: [1, 2, 3], small: [1, 3], large: [3, 8] },
  { prefix: "ESM", positions: [1, 2], small: [1, 2], large: [2, 6] },
  { prefix: "CER", positions: [1, 2, 3], small: [6, 20], large: [30, 90] },
  { prefix: "POR", positions: [1, 2], small: [6, 20], large: [25, 70] },
  { prefix: "MAT", positions: [1, 2, 3], small: [2, 8], large: [10, 30] },
  { prefix: "FER", positions: [1, 2, 3, 4], small: [1, 5], large: [4, 12] },
  { prefix: "HER", positions: [1, 2, 3], small: [1, 2], large: [2, 4] },
];

/**
 * A counter ticket: a few bags, some bricks, a hardware item. Only `small` is used. Positions
 * are a subset of the pools above (the opening stock treats them as sold articles).
 */
export const TICKET_POOLS: readonly ArticlePool[] = [
  { prefix: "CEM", positions: [1, 2, 3], small: [1, 4], large: [1, 4] },
  { prefix: "CAL", positions: [1, 2], small: [1, 3], large: [1, 3] },
  { prefix: "ADH", positions: [1, 2, 4], small: [1, 3], large: [1, 3] },
  { prefix: "MOR", positions: [1, 2], small: [1, 2], large: [1, 2] },
  { prefix: "ARS", positions: [1, 2, 3], small: [1, 5], large: [1, 5] },
  { prefix: "YES", positions: [1, 2], small: [1, 2], large: [1, 2] },
  { prefix: "LHU", positions: [1, 2, 3], small: [10, 60], large: [10, 60], step: 10 },
  { prefix: "BLO", positions: [1, 2], small: [5, 20], large: [5, 20], step: 5 },
  { prefix: "HIE", positions: [1, 2], small: [1, 4], large: [1, 4] },
  { prefix: "ALC", positions: [1, 6], small: [1, 2], large: [1, 2] },
  { prefix: "FER", positions: [1, 2, 3, 4], small: [1, 3], large: [1, 3] },
  { prefix: "HER", positions: [1, 2, 3], small: [1, 1], large: [1, 1] },
  { prefix: "AGA", positions: [1, 2, 3, 4, 5], small: [2, 6], large: [2, 6] },
  { prefix: "AGC", positions: [1, 2, 3, 4], small: [1, 2], large: [1, 2] },
  { prefix: "PLP", positions: [1, 2, 3], small: [2, 6], large: [2, 6] },
];

/**
 * Articles whose opening count is deliberately short, so the negative-stock and shortage
 * views have content. Random baskets never use them; the scenario sells them on purpose.
 */
export const SHORT_STOCK: Readonly<Record<string, number>> = {
  HIE004: 15, // Hierro ø12: a stockpile owes more than there is (shortage).
  MAL003: 0, // Malla Q188: sold without stock (negative).
  CEM007: 3, // Cemento blanco x 25 kg: sold above stock (negative).
  VIG004: 4, // Vigueta 5 m: low stock.
  HCC004: 0, // HCCA 20 cm: never counted.
};

/** Opening stock range per group (code prefix): [min, max, step]. */
export const OPENING_STOCK_BY_PREFIX: Readonly<Record<string, readonly [number, number, number]>> = {
  CEM: [600, 1100, 10],
  CAL: [300, 600, 10],
  YES: [40, 120, 5],
  ADH: [80, 220, 5],
  MOR: [80, 200, 5],
  ARG: [60, 120, 1],
  ARB: [25, 50, 1],
  ARS: [120, 300, 10],
  LHU: [9000, 16000, 100],
  LCO: [28000, 40000, 100],
  BLO: [3500, 5500, 50],
  HCC: [1000, 1600, 10],
  VIG: [80, 200, 5],
  HIE: [500, 1100, 10],
  MAL: [140, 240, 5],
  ALC: [200, 500, 10],
  ARM: [100, 400, 10],
  PLA: [150, 300, 5],
  PLP: [200, 400, 10],
};

/** Opening stock range by unit for the groups not listed above. */
export const OPENING_STOCK_BY_UNIT: Readonly<Record<string, readonly [number, number, number]>> = {
  u: [25, 140, 1],
  bag: [40, 150, 5],
  m3: [15, 40, 1],
  m2: [180, 600, 10],
  m: [100, 400, 10],
  kg: [60, 250, 10],
  bar: [40, 150, 5],
  l: [20, 80, 2],
};

/** Articles bought one by one or by pallet: their opening count is small whatever the group. */
export const SMALL_COUNT_CODES: readonly string[] = ["LHU007", "LHU008", "LCO002", "ALC004", "ALC005", "ARM003", "ARM004"];

/** A typical stockpile ("acopio") package: article code and quantity. */
export type Package = readonly (readonly [code: string, quantity: number])[];

/**
 * The six stockpiles. Days are calendar days before "now": a Saturday moves to the Friday before,
 * a Sunday to the Monday after (to the Friday before when that Monday is today). Deliveries are
 * made by the warehouse user.
 */
export interface StockpileScenario {
  customer: string;
  invoices: readonly { daysAgo: number; paymentTerm: "cash" | "account"; items: Package }[];
  deliveries: readonly { daysAgo: number; items: Package }[];
  /** Partial credit note of goods not withdrawn yet. */
  creditNote?: { daysAgo: number; items: Package; notes: string };
}

export const STOCKPILES: readonly StockpileScenario[] = [
  {
    // Four partial deliveries, still owed.
    customer: "Constructora Sierras del Tandil S.A.",
    invoices: [
      {
        daysAgo: 56,
        paymentTerm: "account",
        items: [
          ["CEM001", 300],
          ["CAL001", 150],
          ["LHU002", 6000],
          ["HIE002", 200],
          ["HIE003", 120],
          ["ARG002", 30],
        ],
      },
    ],
    deliveries: [
      { daysAgo: 50, items: [["CEM001", 60], ["LHU002", 2000], ["ARG002", 10]] },
      { daysAgo: 41, items: [["CEM001", 80], ["CAL001", 50], ["HIE002", 100]] },
      { daysAgo: 27, items: [["LHU002", 1500], ["HIE003", 60], ["ARG002", 8]] },
      { daysAgo: 9, items: [["CEM001", 50], ["CAL001", 40], ["HIE002", 50]] },
    ],
  },
  {
    // Two stockpile invoices of the same cement, before and after the supplier price increase.
    customer: "Desarrollos La Cascada S.A.",
    invoices: [
      {
        daysAgo: 47,
        paymentTerm: "cash",
        items: [
          ["CEM001", 200],
          ["LCO001", 8000],
          ["MAL002", 40],
        ],
      },
      {
        daysAgo: 22,
        paymentTerm: "cash",
        items: [
          ["CEM001", 150],
          ["CAL002", 100],
        ],
      },
    ],
    deliveries: [
      { daysAgo: 40, items: [["CEM001", 120], ["LCO001", 4000]] },
      { daysAgo: 18, items: [["CEM001", 150], ["MAL002", 20]] },
      { daysAgo: 6, items: [["LCO001", 2000], ["CAL002", 30]] },
    ],
  },
  {
    // Fully delivered.
    customer: "Jorge Luis Ramírez",
    invoices: [
      {
        daysAgo: 45,
        paymentTerm: "cash",
        items: [
          ["CEM002", 80],
          ["CAL001", 40],
          ["LHU001", 2000],
          ["ARG001", 6],
        ],
      },
    ],
    deliveries: [
      { daysAgo: 38, items: [["CEM002", 40], ["LHU001", 1000], ["ARG001", 3]] },
      { daysAgo: 31, items: [["CEM002", 40], ["CAL001", 40], ["LHU001", 1000], ["ARG001", 3]] },
    ],
  },
  {
    // Untouched: nothing withdrawn yet.
    customer: "Marcela Beatriz Iriarte",
    invoices: [
      {
        daysAgo: 15,
        paymentTerm: "cash",
        items: [
          ["CEM003", 60],
          ["ADH001", 40],
          ["CAL003", 30],
        ],
      },
    ],
    deliveries: [],
  },
  {
    // One delivery, then a partial credit note of what was not withdrawn.
    customer: "Ricardo Oscar Pagola",
    invoices: [
      {
        daysAgo: 35,
        paymentTerm: "account",
        items: [
          ["CEM001", 50],
          ["LHU002", 1500],
          ["HIE001", 60],
        ],
      },
    ],
    deliveries: [{ daysAgo: 28, items: [["CEM001", 20], ["LHU002", 600]] }],
    creditNote: {
      daysAgo: 14,
      items: [
        ["LHU002", 400],
        ["HIE001", 60],
      ],
      notes: "Cambio de proyecto: se acredita parte de lo acopiado que no se retiró.",
    },
  },
  {
    // Owes more ø12 iron than there is in stock: "Por artículo" shows the shortage.
    customer: "Inmobiliaria y Constructora Calvario S.A.",
    invoices: [
      {
        daysAgo: 24,
        paymentTerm: "account",
        items: [
          ["HIE004", 60],
          ["CEM001", 120],
          ["BLO003", 1500],
        ],
      },
    ],
    deliveries: [
      { daysAgo: 17, items: [["HIE004", 10], ["CEM001", 40], ["BLO003", 500]] },
      { daysAgo: 4, items: [["CEM001", 40]] },
    ],
  },
];

/** Supplier list re-imported inside the window (cost increase, source `import`). */
export const SUPPLIER_LIST_UPDATE = {
  supplierTaxIdBody: "70812345", // Distribuidora Materiales del Centro
  daysAgo: 30,
  pct: "6",
  fileName: "lista-materiales-del-centro-oct.csv",
} as const;

/** Bulk increase on one supplier's costs (source `bulk`). */
export const BULK_INCREASE = {
  supplierTaxIdBody: "68934120", // Canteras y Ladrillos Sierra Alta
  daysAgo: 12,
  pct: "5",
} as const;

export const NOTES = {
  wrongInvoice: "Anulación: factura emitida con artículos equivocados.",
  totalReturn: "Anulación: el cliente devolvió toda la mercadería.",
  totalReturnSecond: "Anulación por devolución total: la obra se suspendió.",
  partialReturn: "Devolución de bolsas sobrantes de obra.",
  brokenBricks: "Bonificación por ladrillos rotos en la descarga.",
  reducedOrder: "El cliente redujo el pedido antes de retirarlo.",
  voidedDeliveryNote: "Remito cargado por error: se repite con el cliente correcto.",
  deliveryFirst: "Entregado en obra; se factura a fin de semana.",
  advancePayment: "Adelanto a cuenta de la próxima compra.",
} as const;

export const TRANSFER_BANKS: readonly string[] = ["Banco Nación", "Banco Provincia", "Galicia", "Santander", "BBVA"];
