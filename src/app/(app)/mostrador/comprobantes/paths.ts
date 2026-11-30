// URLs of the counter's document screens (T14), in one place.

export const DOCUMENTS_BASE_PATH = "/mostrador/comprobantes";
export const EDITOR_PATH = "/mostrador/nuevo";

export function documentPath(documentId: number): string {
  return `${DOCUMENTS_BASE_PATH}/${documentId}`;
}

/** Conversion target as it travels in the editor's URL (`?para=`). */
export type EditorTargetParam = "factura" | "remito";

/**
 * The editor: empty, for a customer (`?cliente=`), editing a draft quote (`?borrador=`), or
 * converting a document (`?desde=<id>&para=factura|remito`).
 */
export function editorPath(
  options: {
    customerId?: number;
    draftId?: number;
    originId?: number;
    target?: EditorTargetParam;
  } = {},
): string {
  const params = new URLSearchParams();
  if (options.originId !== undefined) {
    params.set("desde", String(options.originId));
    if (options.target) params.set("para", options.target);
  } else if (options.draftId !== undefined) {
    params.set("borrador", String(options.draftId));
  } else if (options.customerId !== undefined) {
    params.set("cliente", String(options.customerId));
  }
  const query = params.toString();
  return query ? `${EDITOR_PATH}?${query}` : EDITOR_PATH;
}

export interface DocumentListQuery {
  type?: string;
  status?: string;
  q?: string;
  from?: string;
  to?: string;
  customerId?: number;
  page?: number;
}

/** `/mostrador/comprobantes?tipo=&estado=&q=&desde=&hasta=&cliente=&pagina=`. */
export function documentListPath(query: DocumentListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.type) params.set("tipo", query.type);
  if (query.status) params.set("estado", query.status);
  if (query.q) params.set("q", query.q);
  if (query.from) params.set("desde", query.from);
  if (query.to) params.set("hasta", query.to);
  if (query.customerId !== undefined) params.set("cliente", String(query.customerId));
  if (query.page !== undefined && query.page > 1) params.set("pagina", String(query.page));
  const search = params.toString();
  return search ? `${DOCUMENTS_BASE_PATH}?${search}` : DOCUMENTS_BASE_PATH;
}
