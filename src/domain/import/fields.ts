import type { ImportFieldSpec, ImportFieldType, ImportKind } from "./types";

/**
 * Field specs of every import kind: what columns a file can bring, which are required and
 * under which header names they usually arrive. Aliases are written already normalized
 * (see `normalizeText`): lower case, no accents, no punctuation.
 *
 * The Spanish label of the field (`labelKey`) is always accepted as a header too, so the
 * downloadable templates map themselves.
 */

function field<Kind extends ImportKind, Key extends string>(
  kind: Kind,
  key: Key,
  type: ImportFieldType,
  required: boolean,
  aliases: readonly string[],
) {
  return {
    key,
    labelKey: `import.fields.${kind}.${key}.label`,
    helpKey: `import.fields.${kind}.${key}.help`,
    required,
    type,
    aliases,
  } as const;
}

const ARTICLE_CODE_ALIASES = [
  "codigo",
  "cod",
  "cod art",
  "codigo articulo",
  "codigo de articulo",
  "codigo del articulo",
  "cod articulo",
  "codigo art",
  "codigo interno",
  "cod interno",
  "codigo producto",
  "cod producto",
  "nro articulo",
  "id articulo",
  "sku",
  "code",
] as const;

const DESCRIPTION_ALIASES = [
  "descripcion",
  "desc",
  "detalle",
  "articulo",
  "producto",
  "nombre",
  "denominacion",
  "material",
  "concepto",
  "description",
] as const;

/**
 * Most specific first: with two candidates, "precio s/IVA" beats "precio c/IVA".
 * Headers that look like a sale price ("Precio venta", "PVP", "Lista 1"...) are never
 * suggested as a cost, whatever alias they contain (see `suggestMapping`).
 */
const COST_ALIASES = [
  "costo",
  "costo s iva",
  "costo sin iva",
  "costo neto",
  "precio s iva",
  "precio sin iva",
  "precio neto",
  "neto",
  "precio costo",
  "precio de costo",
  "precio compra",
  "precio de compra",
  "p lista",
  "precio lista",
  "precio de lista",
  "p unit",
  "p unitario",
  "precio unitario",
  "precio unit",
  "precio",
  "importe",
  "lista",
  "costo c iva",
  "costo con iva",
  "precio c iva",
  "precio con iva",
] as const;

const DOC_NUMBER_ALIASES = [
  "cuit dni",
  "cuit o dni",
  "dni cuit",
  "cuit",
  "cuit cuil",
  "cuil",
  "dni",
  "documento",
  "nro documento",
  "no documento",
  "n documento",
  "numero documento",
  "numero de documento",
  "nro de documento",
  "nro doc",
  "doc",
  "nro cuit",
  "numero de cuit",
  "cuit cliente",
  "dni cliente",
  "documento cliente",
  "identificacion tributaria",
] as const;

const QUANTITY_ALIASES = ["cantidad", "cant", "unidades"] as const;

export const IMPORT_FIELDS = {
  articles: [
    field("articles", "code", "text", true, ARTICLE_CODE_ALIASES),
    field("articles", "description", "text", true, DESCRIPTION_ALIASES),
    field("articles", "category", "text", false, [
      "rubro",
      "categoria",
      "subrubro",
      "familia",
      "linea",
      "grupo",
      "seccion",
    ]),
    field("articles", "unit", "unit", false, [
      "unidad",
      "unidad de medida",
      "u medida",
      "un",
      "u",
      "um",
      "u m",
      "unid",
      "medida",
      "presentacion",
    ]),
    field("articles", "supplier", "text", false, [
      "proveedor",
      "prov",
      "nombre proveedor",
      "razon social proveedor",
    ]),
    field("articles", "supplier_code", "text", false, [
      "codigo proveedor",
      "codigo de proveedor",
      "codigo del proveedor",
      "cod proveedor",
      "cod prov",
      "codigo prov",
      "codigo fabrica",
      "cod fabrica",
      "codigo de fabrica",
      "codigo origen",
      "ref proveedor",
      "referencia proveedor",
    ]),
    field("articles", "vat_rate", "vat_rate", false, [
      "iva",
      "alicuota",
      "alicuota iva",
      "alicuota de iva",
      "tasa iva",
      "tasa de iva",
      "porcentaje iva",
      "porc iva",
    ]),
    field("articles", "cost", "cost", false, COST_ALIASES),
  ],
  supplier_price_list: [
    // In a supplier's own file a plain "Código" is the supplier's code, not ours.
    field("supplier_price_list", "supplier_code", "text", false, [
      "codigo proveedor",
      "codigo de proveedor",
      "codigo del proveedor",
      "cod proveedor",
      "cod prov",
      "codigo",
      "cod",
      "cod art",
      "codigo articulo",
      "codigo de articulo",
      "cod articulo",
      "codigo producto",
      "cod producto",
      "codigo fabrica",
      "sku",
      "referencia",
      "ref",
      "item",
      "code",
    ]),
    field("supplier_price_list", "code", "text", false, [
      "codigo interno",
      "cod interno",
      "codigo propio",
      "nuestro codigo",
      "codigo corralon",
      "codigo cliente",
      "cod cliente",
      "codigo sistema",
    ]),
    field("supplier_price_list", "description", "text", false, DESCRIPTION_ALIASES),
    field("supplier_price_list", "cost", "cost", true, COST_ALIASES),
  ],
  customers: [
    field("customers", "legal_name", "text", true, [
      "razon social",
      "nombre",
      "cliente",
      "nombre y apellido",
      "apellido y nombre",
      "nombre cliente",
      "nombre del cliente",
      "denominacion",
      "titular",
      "nombre fantasia",
    ]),
    field("customers", "doc_type", "doc_type", false, [
      "tipo documento",
      "tipo de documento",
      "tipo doc",
      "tipo de doc",
      "tipo",
      "tipo id",
    ]),
    field("customers", "doc_number", "doc_number", false, DOC_NUMBER_ALIASES),
    field("customers", "vat_condition", "vat_condition", false, [
      "condicion iva",
      "condicion de iva",
      "cond iva",
      "condicion frente al iva",
      "situacion iva",
      "situacion frente al iva",
      "categoria iva",
      "cat iva",
      "tipo iva",
      "iva",
      "tipo responsable",
      "responsabilidad iva",
      "condicion fiscal",
    ]),
    field("customers", "address", "text", false, [
      "direccion",
      "domicilio",
      "domicilio fiscal",
      "calle",
      "dir",
    ]),
    field("customers", "phone", "text", false, [
      "telefono",
      "tel",
      "celular",
      "cel",
      "whatsapp",
      "movil",
      "tel cel",
      "telefono celular",
    ]),
    field("customers", "email", "email", false, [
      "email",
      "e mail",
      "mail",
      "correo",
      "correo electronico",
    ]),
    field("customers", "price_list", "text", false, [
      "lista de precios",
      "lista precios",
      "lista de precio",
      "lista precio",
      "lista",
    ]),
  ],
  opening_account_balances: [
    field("opening_account_balances", "doc_number", "doc_number", true, DOC_NUMBER_ALIASES),
    field("opening_account_balances", "amount", "amount", true, [
      "saldo",
      "saldo actual",
      "saldo cuenta corriente",
      "saldo cta cte",
      "saldo deudor",
      "importe",
      "monto",
      "deuda",
      "total",
    ]),
  ],
  opening_stock: [
    field("opening_stock", "code", "text", true, ARTICLE_CODE_ALIASES),
    field("opening_stock", "quantity", "quantity", true, [
      ...QUANTITY_ALIASES,
      "stock",
      "stock actual",
      "existencia",
      "existencias",
      "saldo",
    ]),
  ],
  opening_stockpile: [
    field("opening_stockpile", "doc_number", "doc_number", true, DOC_NUMBER_ALIASES),
    field("opening_stockpile", "code", "text", true, ARTICLE_CODE_ALIASES),
    field("opening_stockpile", "quantity", "quantity", true, [
      ...QUANTITY_ALIASES,
      "pendiente",
      "cantidad pendiente",
      "pendiente de entrega",
      "a entregar",
      "saldo",
    ]),
  ],
} as const satisfies Record<ImportKind, readonly ImportFieldSpec[]>;

/** Field keys of a kind: `FieldKey<"articles">` is "code" | "description" | ... */
export type FieldKey<K extends ImportKind = ImportKind> = (typeof IMPORT_FIELDS)[K][number]["key"];

/**
 * Groups of fields of which at least one has to be mapped (and, per row, filled).
 * A supplier list identifies the article by the supplier's code, by ours, or by both.
 */
export const IMPORT_REQUIRE_ONE_OF: { [K in ImportKind]?: readonly (readonly FieldKey<K>[])[] } = {
  supplier_price_list: [["supplier_code", "code"]],
};

export function importFields(kind: ImportKind): readonly ImportFieldSpec[] {
  return IMPORT_FIELDS[kind];
}
