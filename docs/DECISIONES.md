# Decisiones

Decisiones tomadas donde los docs eran ambiguos. Todas son revisables; las marcadas **[cliente]** dependen de algo que hay que confirmar en el relevamiento.

## Vuelta 1

| # | Tema | Decisión | Por qué |
|---|---|---|---|
| 1 | Nombres en inglés | "Acopio" = `stockpile`, "comprobante" = `document`, "remito" = `delivery_note`, "mostrador" = `counter`, "depósito" = `warehouse`. Glosario en `MODELO-DATOS.md`. | Hace falta un vocabulario único antes de escribir el schema. |
| 2 | Rutas | Las URLs quedan en español (`/mostrador`, `/deposito`, `/admin`) porque las ve el usuario; carpetas internas y código en inglés. | `CLAUDE.md` ya define esas rutas. |
| 3 | Gestor de paquetes | pnpm. | Ya está instalado; más rápido que npm. |
| 4 | Importes | `numeric` en Postgres y aritmética decimal en la app (`decimal.js`), nunca `number` para plata. Redondeo a 2 decimales por ítem. | Evita errores de centavos en totales e IVA. |
| 5 | Precios | Costos y precios se guardan **sin IVA**. Las listas tipo `margin` calculan precio = costo × (1 + margen) y el resultado se guarda en `prices`; las `fixed` se cargan a mano. **[cliente]** | Con factura A se necesita el neto; el final se calcula. Hay que ver cómo piensan los precios en el mostrador. |
| 6 | Historial de costo | `price_history` con `price_list_id = null` registra cambios de costo. | Una sola tabla de historial para costo y precios. |
| 7 | Cobros | Las aplicaciones se hacen a nivel recibo (`payment_applications.receipt_id`), no por medio de pago. Cambia respecto del borrador original. | Un recibo con dos medios de pago que cancela una factura no tiene una aplicación "por medio". |
| 8 | Venta de contado | Toda factura genera un debe en cuenta corriente; si es de contado, en el mismo paso se emite el recibo que la cancela. | Un solo camino para todos los saldos; el reporte de deudores sale de un único lugar. |
| 9 | Stock y factura | La factura no mueve stock. El mostrador ofrece "facturar y entregar", que emite factura + remito juntos. **[cliente]** | Respeta la regla de `CLAUDE.md` sin obligar a dos pasos en la venta común. |
| 10 | Nota de crédito | Revierte cuenta corriente siempre. Opción "devolver mercadería" genera movimiento de stock `return`. Sobre una factura de acopio, revierte solo lo pendiente de entrega. | Cubre anulación y devolución sin modelar más tipos. |
| 11 | Numeración | Facturas y notas de crédito: las numera el `InvoiceAuthorizer` (último autorizado + 1). Presupuestos, remitos y recibos: secuencia interna por tipo y punto de venta, letra X. | Regla de `CLAUDE.md`; los no fiscales necesitan número igual. |
| 12 | Acopio | Modelado en unidades. Alternativa en pesos documentada en `MODELO-DATOS.md`. **[cliente]** | Pedido explícito para la Vuelta 1. |
| 13 | Tests de base | Los tests de servicios corren contra PGlite (Postgres embebido) con las mismas migraciones; la app usa Postgres en Docker. | Tests rápidos y sin depender de que Docker esté levantado. |
| 14 | Login | Email + contraseña, sesión en cookie firmada, usuarios del seed. Sin recupero de contraseña ni alta de usuarios por UI. | "Login simple" para la demo. |
| 15 | PWA / offline | La Vuelta 1 deja la app instalable (manifest) pero **no** funciona sin conexión. El estado `pending_cae` y su reintento sí se implementan. | Offline real es un trabajo aparte y no está en el pedido de esta vuelta. |
| 16 | Fuera de la Vuelta 1 aunque el modelo lo soporta | Pedidos, notas de débito y límite de crédito: existen en el schema, sin pantalla. | El pedido de la vuelta solo incluye presupuesto → remito / factura → nota de crédito. |
| 17 | Saldos iniciales | El importador carga saldo de cuenta corriente, stock y acopios pendientes como movimientos de apertura (`opening`). | La migración desde Ábaco necesita los tres (`ROADMAP.md`). |
| 18 | ARCA real | Cliente propio y mínimo de WSAA + WSFE (SOAP por `fetch`, firma CMS en el servidor), detrás de `InvoiceAuthorizer`, apagado por `ARCA_MODE=mock`. Se evalúa `arca-sdk` cuando haya certificado. | Sin certificado no se puede probar una librería externa; el cliente propio se testea con respuestas grabadas. |
| 19 | Letra de factura a monotributistas | Configurable: `company.monotax_invoice_letter` (`A` \| `B`), por defecto `A`, editable por el admin. La función que decide la letra recibe ese valor. **[cliente]** | Desde la RG 5003/2021 un responsable inscripto le emite Factura A al monotributista, pero el borrador original decía B; se deja el switch hasta validarlo con el contador del cliente. |
| 20 | Scaffold (T01) | Next.js 16 con la configuración por defecto de `create-next-app` (`cacheComponents` y `partialPrefetching` activos, Tailwind 4 vía `@tailwindcss/turbopack`). shadcn/ui con su estilo por defecto actual (`base-nova`, sobre Base UI en vez de Radix). | Son los defaults estables de hoy; apartarse de ellos es pelear contra el framework. Con `cacheComponents`, lo que lea cookies o la base tiene que ir dentro de `<Suspense>` (afecta a T04 en adelante). |
| 21 | Migraciones | Viven en `src/server/db/migrations` y las aplica `scripts/db/migrate.ts` (migrador de Drizzle), no `drizzle-kit migrate`. La `0000_init` es un no-op; T02 puede reemplazarla por el schema real. Postgres local en Docker, puerto **5433** del host. | El mismo migrador y carpeta sirven para PGlite en los tests (decisión 13). El 5433 evita chocar con otros Postgres de la máquina. |
