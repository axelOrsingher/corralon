# CLAUDE.md — Corralón (nombre provisorio)

Sistema de gestión a medida para un corralón de materiales de Tandil que hoy usa **Ábaco Software** (Tandil, plan ~$180–200k/mes con IVA). Objetivo: reemplazar a Ábaco en el uso diario con algo más simple, rápido y barato, y después sumar features que Ábaco no tiene.

**Estado:** demo del MVP (Vuelta 1) casi completa, pre-relevamiento. Todavía no vimos cómo usan Ábaco en el mostrador. Todo lo que dice "a confirmar" se valida con el cliente antes de codear. El estado al día, qué falta y cómo levantar el proyecto están en `docs/ESTADO.md`.

## Qué es el producto (leer antes de tocar código)

Usuarios:

1. **Mostrador / vendedor**: arma presupuestos, factura, emite remitos, consulta stock y precios, cobra.
2. **Depósito / playa**: prepara y entrega mercadería contra remito (muchas veces entregas parciales de un acopio).
3. **Dueño / administración**: actualiza listas de precios, controla cuentas corrientes, acopios pendientes, caja y reportes.

Lo que hace a un corralón distinto de un comercio cualquiera:

- **Acopios**: el cliente paga materiales por adelantado y los retira de a poco durante la obra. El sistema tiene que saber siempre "qué le debemos a cada cliente".
- **Miles de artículos** con listas de proveedores que cambian todo el tiempo (inflación). Actualizar precios es una tarea crítica y diaria.
- **Cuenta corriente** fuerte: constructores y clientes habituales compran a cuenta.
- **Remitos** separados de la factura: se factura una cosa y se entrega en varias veces, o se entrega antes de facturar.

## Fuera de alcance del MVP (NO implementar todavía)

Contabilidad general, sueldos, multiempresa, ecommerce, app de reparto, balanzas, retenciones/percepciones complejas, multimoneda, factura de crédito MiPyME, exportación.

## Stack (no cambiar sin preguntar)

- **Next.js** (App Router, TypeScript, Server Actions). Una app con rutas por rol: `/mostrador`, `/deposito`, `/admin`.
- **Postgres** con **Drizzle ORM** y migraciones (`src/server/db`). En desarrollo corre en Docker (`docker compose up -d`, puerto 5433). Hosting de producción a definir. Gestor de paquetes: **pnpm**. Tests: **Vitest** (servicios contra PGlite).
- **Tailwind + shadcn/ui**. Desktop-first para el mostrador (teclado rápido, atajos), mobile-first para depósito.
- **PWA** instalable. Tiene que tolerar cortes de internet (ver reglas).
- **Facturación ARCA**: librería open source que hable directo con WSAA + WSFE (candidatas: `arca-sdk` en TS, PyAfipWs en Python como referencia). **No** depender de Afip SDK (afip.js) porque exige token pago en producción. Certificado y clave privada solo en el servidor, nunca en el cliente.
- PDF de comprobantes con QR de ARCA; envío por WhatsApp (link) y email.
- Referencia de modelado fiscal: localización argentina de Odoo (`l10n_ar`, `l10n_ar_edi`). Mirarla para tipos de comprobante y condiciones de IVA, no usarla como base.

## Modelo de datos (borrador — ver docs/MODELO-DATOS.md)

Principio central: **todo saldo es la suma de movimientos**. Nunca guardar "stock actual", "saldo de cuenta corriente" o "pendiente de acopio" como un número que se pisa. Se calculan con views (o se materializan con triggers si hace falta performance).

## Reglas de negocio (obligatorias)

- Flujo de comprobantes: **presupuesto → (pedido) → remito / factura → nota de crédito**. Un presupuesto se convierte en factura sin re-tipear nada.
- Factura A a responsables inscriptos, B a consumidor final y exentos. A monotributistas: A o B según la configuración de la empresa (`company.monotax_invoice_letter`, por defecto A por RG 5003/2021; **a confirmar** con el contador del cliente). La letra la decide la condición de IVA del cliente, no el vendedor.
- Numeración de facturas: la manda ARCA (último autorizado + 1). Nunca numerar a mano.
- Una factura sin CAE no existe para el cliente: si ARCA no responde, queda en estado `pendiente_cae` y se reintenta. El remito sí se puede emitir sin internet.
- Anular una factura = nota de crédito. Nunca borrar comprobantes autorizados.
- Stock se mueve con remitos (salida) y recepciones de compra (entrada), no con la factura. A confirmar con el cliente.
- Acopio: al facturar un acopio se genera un saldo a entregar por artículo; cada remito de entrega lo descuenta. **A confirmar:** si el acopio congela precio en unidades o es saldo en pesos.
- Toda modificación de precios queda en historial (quién, cuándo, de cuánto a cuánto).
- Auditoría: quién creó/anuló cada comprobante.

## Documentos

- `docs/ESTADO.md` — **dónde estamos y qué falta**: qué está hecho, qué queda, limitaciones conocidas y cómo levantar el proyecto. Es la puerta de entrada para quien se suma.
- `docs/FEATURES.md` — features de Ábaco relevantes (inventario) y qué entra al MVP.
- `docs/ROADMAP.md` — fases.
- `docs/MODELO-DATOS.md` — borrador de tablas.
- `docs/IDEAS.md` — features nuevas que Ábaco no tiene (a completar).
- `docs/PREGUNTAS-CLIENTE.md` — lo que hay que preguntar en el relevamiento.
- `docs/ARCA.md` — facturación electrónica: autorizador mock y cliente WSAA + WSFE (apagado), qué falta verificar y cómo activar homologación.
- `docs/PLAN-VUELTA-1.md` — tareas de la Vuelta 1 (demo del MVP) con criterio de terminado.
- `docs/DECISIONES.md` — decisiones tomadas donde los docs eran ambiguos.

Subagentes en `.claude/agents/`: `implementer` (una tarea acotada con tests) y `reviewer` (revisión fresca del diff).

## Cómo trabajar en este repo

- **Idioma: código, nombres de archivos, tablas, columnas, variables, comentarios, commits y ramas en INGLÉS. Todo lo visible para el usuario (UI, mensajes, PDFs) en ESPAÑOL (Argentina).** Los textos de UI van centralizados (ej. `src/i18n/es.ts`), no hardcodeados por todos lados.
- **Mantener los .md actualizados** (hay varias personas trabajando en el repo y se guían por ellos): cada cambio de alcance, modelo de datos o decisión técnica se refleja en `CLAUDE.md` y en `docs/` en el mismo commit. Marcar en `docs/FEATURES.md` lo que ya está hecho. **Todo commit que cierra, abre o cambia el estado de una tarea actualiza `docs/ESTADO.md`** (fecha, qué está hecho, qué falta, limitaciones conocidas); las decisiones nuevas van a `docs/DECISIONES.md` y lo que dependa del cliente, también a `docs/PREGUNTAS-CLIENTE.md`.
- Antes de implementar un módulo, revisar si tiene "a confirmar" en estos docs y preguntar.
- Probar facturación SIEMPRE en homologación de ARCA antes de producción.
