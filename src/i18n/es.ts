/**
 * Every user-visible string of the app, in Spanish (Argentina).
 * Components and services read them through `t("section.key")`.
 */
export const es = {
  app: {
    name: "Corralón",
    description: "Sistema de gestión para corralón de materiales",
  },
  home: {
    subtitle: "Elegí a qué sector querés entrar.",
    enter: "Entrar",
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
    backToHome: "Volver al inicio",
  },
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
