# Features — inventario de Ábaco y alcance del MVP

Fuente: sitio público de Ábaco Software (abacosoftware.com.ar, consultado nov 2026). Ábaco no publica el listado completo, así que se marca el origen de cada ítem:

- **[Ábaco]** = aparece en su web.
- **[Rubro]** = no figura en su web pero es estándar en un corralón; probablemente lo tienen.
- **[Confirmar]** = hay que ver si el cliente lo usa.

Prioridad: **MVP** · **v2** · **v3** · **No** (no lo vamos a hacer salvo que lo pidan).

✅ = implementado en la demo de la Vuelta 1 (ver `docs/ESTADO.md` para limitaciones). La facturación ARCA está hecha contra un simulador; el cliente real está escrito y sin probar.

## Ventas y comprobantes

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Facturación electrónica ARCA (A, B) | [Ábaco] | MVP |
| ✅ Notas de crédito / débito | [Rubro] | MVP — hecha la nota de crédito; la de débito está en el modelo, sin pantalla |
| ✅ Presupuestos | [Ábaco] | MVP |
| ✅ Remitos (emisión rápida) | [Ábaco] | MVP |
| ✅ Convertir presupuesto → factura/remito sin re-tipear | [Rubro] | MVP |
| Facturación de pedidos por lote | [Ábaco] | v2 |
| ✅ Desglose de bonificaciones / descuentos por ítem y por cliente | [Ábaco] | MVP (simple) → v2 (completo) — hecho el descuento por ítem |
| Multimoneda (facturar en USD) | [Ábaco] | No (salvo que lo usen) |
| Factura de crédito electrónica MiPyME | [Rubro][Confirmar] | v3 |

## Acopios

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Acopios: venta anticipada con saldo a retirar | [Ábaco] | MVP |
| ✅ Entregas parciales contra acopio | [Ábaco] | MVP |
| ✅ Consulta "qué le debemos a cada cliente" | [Rubro] | MVP |
| Acopio congelado en unidades vs. saldo en pesos | [Confirmar] | MVP (decidir modelo) — implementado en unidades; el cambio a pesos está descripto en `MODELO-DATOS.md` |

## Artículos y precios

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Artículos y categorías sin límite | [Ábaco] | MVP |
| ✅ Múltiples listas de precios | [Ábaco] | MVP |
| ✅ Actualización automática / masiva de precios (por % y por proveedor) | [Ábaco] | MVP |
| ✅ Importar lista de proveedor desde Excel/CSV | [Rubro] | MVP |
| Actualización de precios hecha por el proveedor del software (servicio de Ábaco en plan Full) | [Ábaco] | MVP → reemplazar con importación/IA (ver IDEAS) |
| ✅ Historial de precios | [Rubro] | MVP |
| ✅ Unidades de medida y conversiones (bolsa, m³, m², barra, kg) | [Rubro] | MVP — hechas las unidades; sin conversiones entre unidades |
| Código de barras | [Rubro][Confirmar] | v2 |

## Stock

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Control de stock | [Ábaco] | MVP |
| Alertas de stock mínimo | [Rubro] | v2 |
| Stock por ubicación / depósito | [Ábaco] (agronomías) | v2 si tienen más de un depósito |
| Ajustes e inventario físico | [Rubro] | v2 |

## Clientes, cuentas corrientes y cobros

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Base de clientes centralizada | [Ábaco] | MVP |
| ✅ Cuentas corrientes | [Ábaco] | MVP |
| ✅ Cobros y aplicación de pagos a comprobantes | [Ábaco] | MVP |
| ✅ Resumen de cuenta para enviar al cliente | [Rubro] | MVP |
| Cheques (propios y de terceros, cartera) | [Rubro][Confirmar] | v2 |
| Límite de crédito por cliente | [Rubro] | v2 |

## Compras y proveedores

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Proveedores | [Rubro] | MVP (datos básicos) |
| Recepción de mercadería (entrada de stock) | [Rubro] | v2 |
| Facturas de compra y cuenta corriente proveedores | [Rubro] | v2 |

## Caja y reportes

| Feature | Origen | Prioridad |
|---|---|---|
| Caja diaria (apertura/cierre, medios de pago) | [Rubro] | v2 |
| ✅ Informes estadísticos exportables | [Ábaco] | MVP (ventas y deudores) → v2 |
| Libro IVA ventas | [Rubro] | v2 |

## Integraciones y extras

| Feature | Origen | Prioridad |
|---|---|---|
| Integración ecommerce (Tienda Nube, Mercado Libre, WooCommerce) | [Ábaco] | v3 [Confirmar] |
| Medios de pago | [Ábaco] | v3 |
| Balanzas | [Ábaco] | No |
| App para celulares/tablets | [Ábaco] (distribuidores) | MVP vía PWA ✅ — instalable (manifest e íconos, `DECISIONES.md` 90) y las pantallas de depósito están hechas para celular; no funciona sin conexión (sin service worker) |
| Armado de cargas para reparto | [Ábaco] (distribuidores) | v3 |
| Multiempresa | [Ábaco] (plan Full) | No |
| ✅ Usuarios ilimitados con permisos por rol | [Ábaco] | MVP (roles básicos) |
| Soporte técnico mensual (2–6 hs) | [Ábaco] | Incluir en el abono |

## Lo que Ábaco no tiene

Features propios, fuera del inventario de Ábaco. Las ideas están en `docs/IDEAS.md`.

| Feature | Origen | Prioridad |
|---|---|---|
| ✅ Bandeja "Hoy" en el inicio del mostrador y de administración: propuestas por reglas fijas (sin CAE, deudas, presupuestos sin respuesta, faltantes y acopios quietos, clientes que dejaron de comprar) con WhatsApp redactado | Propio (no está en Ábaco) | Hecha por adelantado para la demo (`DECISIONES.md` 94). Sin IA; los descartes quedan en el navegador por día; no ve la deuda cargada como saldo inicial; el mensaje lo envía una persona |
| Asistente con chat, comandos y redacción con IA | Propio | Después del relevamiento [Confirmar] (`IDEAS.md`) |

## Resumen del MVP

Artículos + listas de precios con importación y aumentos masivos · clientes · presupuesto → remito / factura ARCA A y B → nota de crédito · stock por movimientos · cuenta corriente y cobros · acopios con entregas parciales · PDF y envío por WhatsApp · usuarios con roles básicos · reportes de ventas y deudores.
