# Plan — Vuelta 1

Objetivo: demo navegable y funcional del MVP ("Resumen del MVP" en `FEATURES.md`) con datos mock de un corralón de Tandil e importación de datos reales por Excel/CSV.

**Estado: aprobado por Axel el 2026-11-28. Completo: las 21 tareas están cerradas.** Las tareas terminadas y commiteadas se marcan con ✅ en su número; quien retome la orquestación sigue desde la primera sin marcar.

Letra a monotributistas: configurable por empresa (`DECISIONES.md` 19). T03 recibe la configuración en la función de letra; T06 suma una pantalla mínima de configuración de empresa en admin para cambiarla.

## Cómo se ejecuta

- Cada tarea: `implementer` → `reviewer` (agente fresco) → correcciones → revisión final del orquestador → commit en inglés.
- Las tareas van en orden. Las marcadas **∥** no comparten archivos con la anterior y pueden correr en paralelo (en un worktree aparte).
- Al cerrar cada bloque: `pnpm lint`, `pnpm typecheck`, `pnpm test` y la app levantada para probar las pantallas del bloque.
- "Terminado" siempre incluye: lint, typecheck y tests en verde, textos de UI en `src/i18n/es.ts`, docs al día.
- Decisiones de diseño ya tomadas: `DECISIONES.md`.

## Estructura del código

```
src/app/login                 login
src/app/(app)/mostrador|deposito|admin   pantallas por rol (route group con el shell)
src/proxy.ts                  primera barrera de rutas (sesión y rol)
src/config/navigation.ts      menú por rol
src/domain/                   lógica pura (totales, IVA, letra, importador) + tests
src/server/db/                schema Drizzle, migraciones, views
src/server/services/          operaciones con transacción (comprobantes, cobros, acopios, precios)
src/server/arca/              InvoiceAuthorizer: mock y real
src/i18n/es.ts                todos los textos visibles
scripts/seed/                 mock data
```

## Bloque 0 — Base

| # | Tarea | Terminado cuando |
|---|---|---|
| T01 ✅ | **Scaffold.** Next.js (App Router, TS estricto), Tailwind, shadcn/ui, ESLint, Vitest, `docker-compose.yml` con Postgres, Drizzle + scripts (`db:migrate`, `db:seed`, `db:reset`), `.env.example`, `src/i18n/es.ts`. | `pnpm lint`, `typecheck`, `test` y `build` pasan; `docker compose up -d` + `pnpm db:migrate` anda; la home renderiza. |
| T02 ✅ | **Schema y migraciones.** Todas las tablas de `MODELO-DATOS.md` y las tres views de saldos. Helper de tests con PGlite. | La migración aplica de cero en Postgres y en PGlite; tests muestran que cada view es la suma de sus movimientos. |
| T03 ✅ | **Lógica de dominio pura.** Plata con decimales, cálculo de ítem / neto / IVA / total, letra según condición de IVA, transiciones de estado de un comprobante. **∥** | Tests cubren redondeos, alícuotas 21 % y 10,5 %, bonificación por ítem, letra por cada condición de IVA y transiciones inválidas. |
| T04 ✅ | **Login y roles.** Login con email y contraseña, sesión en cookie, protección de rutas por rol, layout con navegación por rol. | Cada rol entra solo a sus rutas (admin a todas); sin sesión redirige al login; test de la regla de acceso. |

## Bloque 1 — Artículos, precios e importación

| # | Tarea | Terminado cuando |
|---|---|---|
| T05 ✅ | **Seed de datos maestros.** Empresa, unidades, categorías, ~300 artículos reales con unidad correcta, 5 proveedores, 3 listas (contado, cuenta corriente, mayorista), precios, 40 clientes (RI / monotributo / consumidor final / exento), 3 usuarios. | `pnpm db:seed` carga todo de una, es repetible (resetea y recarga) y los CUIT tienen dígito verificador válido. |
| T06 ✅ | **Artículos y precios (admin).** Listado con búsqueda, alta/edición, precios por lista, historial de precios, aumento masivo por % filtrando por proveedor o categoría con vista previa. | Todo cambio de costo o precio deja fila en `price_history` (test); el aumento masivo muestra antes/después y se aplica en una transacción. |
| T07 ✅ | **Clientes y proveedores.** Listado, búsqueda, alta/edición. Validación de CUIT. **∥** | ABM funcionando; no se puede guardar un CUIT inválido (test). |
| T08 ✅ | **Motor de importación (sin UI).** Lectura de xlsx y csv, detección y mapeo de columnas, validación por fila, cálculo de diferencias (nuevo / cambia / igual / error) para artículos, lista de proveedor, clientes y saldos iniciales. Plantillas descargables. **∥** | Tests con archivos de ejemplo de cada tipo, incluyendo filas con error, separador decimal con coma y encabezados con otros nombres. |
| T09 ✅ | **Importador (admin).** Asistente: subir → mapear columnas → previsualizar diferencias → confirmar. La lista de proveedor actualiza costo y precios de listas por margen, deja historial y registro en `price_list_imports`. Saldos iniciales entran como movimientos de apertura. | Las cuatro importaciones funcionan de punta a punta con las plantillas; confirmar es una sola transacción; reimportar el mismo archivo no cambia nada. |

## Bloque 2 — Ventas

| # | Tarea | Terminado cuando |
|---|---|---|
| T10 ✅ | **Servicio de comprobantes.** Crear presupuesto, convertirlo en remito o factura copiando ítems (`origin_id`), numeración interna, auditoría. | Tests: conversión sin perder ítems ni precios, numeración sin huecos ni duplicados bajo concurrencia, fila de auditoría en cada alta. |
| T11 ✅ | **Facturación con `InvoiceAuthorizer` mock.** Emitir factura A/B: letra por condición de IVA, número y CAE del autorizador, debe en cuenta corriente. Estado `pending_cae` con reintento si el autorizador falla. Nota de crédito total o parcial sobre una factura. | Tests: letra correcta, factura sin CAE queda `pending_cae` y no genera PDF ni deuda duplicada al reintentar, la nota de crédito revierte cuenta corriente, no se puede borrar ni editar un comprobante autorizado. |
| T12 ✅ | **Remitos y stock.** Emitir remito (suelto o desde factura/presupuesto) genera salida en `stock_movements`; devolución por nota de crédito genera entrada. "Facturar y entregar" en un paso. | Tests: el stock de la view coincide con los movimientos después de remitos y devoluciones; la factura sola no mueve stock. |
| T13 ✅ | **Cliente ARCA real, apagado.** WSAA (login con certificado, cache del ticket) + WSFE (`FECompUltimoAutorizado`, `FECAESolicitar`) para homologación, implementando `InvoiceAuthorizer`. Se elige por `ARCA_MODE`; por defecto `mock`. **∥** | Tests con respuestas XML grabadas (éxito, rechazo, timeout → `pending_cae`); certificado y clave solo se leen en el servidor; documentado en el README qué falta para activarlo. |
| T14 ✅ | **Mostrador.** Editor de comprobante pensado para teclado: buscar artículo por código o descripción, cantidad, bonificación, totales en vivo, elegir cliente (precios de su lista). Guardar presupuesto, facturar, remitar, nota de crédito. Listado y detalle de comprobantes. | Se arma un presupuesto de 5 ítems y se factura sin tocar el mouse; el flujo presupuesto → factura → remito → nota de crédito anda en la app. |
| T15 ✅ | **PDF y WhatsApp.** PDF de presupuesto, remito y factura (con CAE y QR de ARCA en formato real con datos mock; factura B con IVA incluido). Botón "enviar por WhatsApp" con link `wa.me` al teléfono del cliente. | Los tres PDF se descargan desde el detalle; el QR decodifica a la URL de ARCA con el JSON del comprobante (test); el link de WhatsApp arma bien el número argentino (test). |

## Bloque 3 — Cuenta corriente, acopios y reportes

| # | Tarea | Terminado cuando |
|---|---|---|
| T16 ✅ | **Cuenta corriente y cobros.** Servicio y pantallas: movimientos y saldo por cliente, registrar cobro con uno o más medios de pago y aplicarlo a comprobantes, resumen de cuenta en PDF. | Tests: no se puede aplicar más que lo adeudado ni más que el cobro; el saldo siempre es la suma de movimientos; cobro sin aplicar queda como saldo a favor. |
| T17 ✅ | **Acopios.** Facturar como acopio genera pendiente por artículo; remito de entrega contra acopio lo descuenta (y mueve stock); pantalla "qué le debemos a cada cliente" con detalle por artículo e historial de entregas. | Tests: no se puede entregar más que lo pendiente; entregas parciales sucesivas dejan el pendiente correcto; nota de crédito sobre acopio revierte solo lo no entregado. |
| T18 ✅ | **Depósito y stock.** Vista mobile-first para depósito: remitos del día y entregas contra acopio. Pantalla de stock actual con detalle de movimientos por artículo. | Usable en 380 px de ancho; el stock mostrado sale de la view; el rol depósito no ve precios ni cuenta corriente. |
| T19 ✅ | **Seed de operaciones.** Usando los servicios reales: comprobantes de los últimos 60 días, clientes con deuda en cuenta corriente, cobros parciales, 6 acopios con entregas parciales, stock inicial. | `pnpm db:seed` deja la demo completa en un comando; un test verifica que los saldos sembrados coinciden con sus movimientos. |
| T20 ✅ | **Reportes (admin).** Ventas por período (por día, por artículo, por cliente; exportable a CSV) y deudores (saldo y antigüedad de la deuda). **∥** | Los totales del reporte coinciden con los comprobantes del seed (test); las notas de crédito restan. |

## Bloque 4 — Cierre

| # | Tarea | Terminado cuando |
|---|---|---|
| T21 ✅ | **Recorrida completa y docs.** Probar en la app el guion de la demo (login por rol, importar lista de proveedor, presupuesto → factura → remito → nota de crédito, cobro, acopio con entrega parcial, reportes). README con cómo levantar todo y cargar la mock data en un comando. `FEATURES.md` con ✅, `CLAUDE.md` y `ROADMAP.md` al día. | El guion pasa de punta a punta desde un clon limpio siguiendo solo el README. |

Al final: resumen corto de qué quedó, qué falta y qué hay que confirmar con el cliente.

## Fuera de esta vuelta

Todo lo marcado v2 / v3 / No en `FEATURES.md`. Además, aunque el modelo los soporta: pedidos, notas de débito, límite de crédito y funcionamiento sin conexión (ver `DECISIONES.md` 15 y 16).
