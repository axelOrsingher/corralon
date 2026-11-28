import type { DomainErrorCode } from "@/domain/errors";

/**
 * Every user-visible string of the app, in Spanish (Argentina).
 * Components and services read them through `t("section.key")`.
 */
export const es = {
  app: {
    name: "Corralón",
    description: "Sistema de gestión para corralón de materiales",
  },
  auth: {
    login: {
      title: "Ingresar",
      subtitle: "Entrá con tu email y contraseña.",
      email: "Email",
      password: "Contraseña",
      submit: "Ingresar",
      submitting: "Ingresando…",
      invalidInput: "Completá el email y la contraseña.",
      invalidCredentials: "El email o la contraseña no son correctos.",
      demoTitle: "Usuarios de la demo",
      demoPassword: "Contraseña para todos: {password}",
    },
    logout: "Salir",
    loading: "Cargando…",
  },
  nav: {
    label: "Navegación principal",
    open: "Abrir menú",
    close: "Cerrar menú",
    items: {
      newDocument: "Nuevo comprobante",
      documents: "Comprobantes",
      customers: "Clientes",
      currentAccount: "Cuenta corriente",
      stockpiles: "Acopios",
      deliveries: "Entregas",
      stock: "Stock",
      articles: "Artículos y precios",
      import: "Importar",
      suppliers: "Proveedores",
      reports: "Reportes",
      settings: "Configuración",
    },
  },
  notFound: {
    title: "No encontramos esa página",
    description: "Puede que la dirección esté mal escrita o que la página ya no exista.",
    back: "Volver al inicio",
  },
  roles: {
    counter: {
      title: "Mostrador",
      description: "Presupuestos, facturas, remitos y cobros.",
    },
    warehouse: {
      title: "Depósito",
      description: "Preparación y entrega de mercadería.",
    },
    admin: {
      title: "Administración",
      description: "Precios, cuentas corrientes, acopios y reportes.",
    },
  },
  common: {
    underConstruction: "Esta sección todavía está en construcción.",
  },
  /** One message per `DomainErrorCode` (src/domain/errors.ts). */
  domainErrors: {
    invalid_number: "\"{value}\" no es un número válido.",
    invalid_quantity: "La cantidad tiene que ser mayor a cero y tener hasta 3 decimales.",
    invalid_unit_price: "El precio unitario no puede ser negativo y admite hasta 2 decimales.",
    invalid_discount: "La bonificación tiene que estar entre 0 y 100 %, con hasta 2 decimales.",
    /** `{rate}` arrives already formatted for es-AR (comma decimal): "10,55". */
    unsupported_vat_rate: "La alícuota de IVA {rate} % no está soportada.",
    document_without_items: "El comprobante tiene que tener al menos un ítem.",
    issuer_not_vat_registered:
      "Solo se pueden emitir comprobantes fiscales si la empresa es responsable inscripto.",
    invalid_origin_letter:
      "Una nota de crédito o de débito lleva la letra de la factura A o B a la que corresponde.",
    invalid_status_transition: "Ese cambio de estado no está permitido para este comprobante.",
    authorized_document_requires_credit_note:
      "Un comprobante autorizado no se puede modificar, anular ni borrar: hay que emitir una nota de crédito.",
    document_not_editable: "Solo se pueden modificar o borrar comprobantes en borrador.",
    invalid_cuit: "El CUIT no es válido.",
    invalid_dni: "El DNI no es válido.",
  } satisfies Record<DomainErrorCode, string>,
} as const;

type Leaves<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${Leaves<T[K]>}`;
}[keyof T & string];

export type TranslationKey = Leaves<typeof es>;

/**
 * Returns the text for a dotted key. `{name}` placeholders are replaced with `params`.
 */
export function t(
  key: TranslationKey,
  params: Record<string, string | number> = {},
): string {
  let node: unknown = es;
  for (const part of key.split(".")) {
    node =
      typeof node === "object" && node !== null
        ? (node as Record<string, unknown>)[part]
        : undefined;
  }
  if (typeof node !== "string") {
    throw new Error(`Missing translation: ${key}`);
  }
  return interpolate(node, params);
}

/** Replaces `{name}` placeholders; unknown placeholders are left as they are. */
export function interpolate(
  text: string,
  params: Record<string, string | number>,
): string {
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}
