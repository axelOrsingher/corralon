# Estado del proyecto

**Última actualización: 2026-11-30.** Este archivo dice dónde estamos y qué falta. Se actualiza en el mismo commit que cada cambio (ver "Cómo trabajar" en `CLAUDE.md`). Si algo de acá no coincide con el código, el código manda y este archivo está desactualizado: corregilo.

## En una frase

La demo del MVP (Vuelta 1) está casi completa: 20 de 21 tareas cerradas y en `main`. Falta la recorrida final en el navegador. Todavía **no hubo relevamiento con el cliente**: todo lo marcado "a confirmar" sigue abierto.

## Cómo levantarlo

Requisitos: Node 24, pnpm 11, Docker Desktop.

```bash
cp .env.example .env        # en Windows: copy .env.example .env
docker compose up -d        # Postgres 17 en localhost:5433
pnpm install
pnpm db:seed                # borra la base local, migra y carga la demo (tarda cerca de 1 minuto)
pnpm dev                    # http://localhost:3000
```

Usuarios de la demo (contraseña `demo1234`):

| Usuario | Rol | Entra a |
|---|---|---|
| `admin@corralon.test` | admin | todo |
| `mostrador@corralon.test` | mostrador | `/mostrador` |
| `deposito@corralon.test` | depósito | `/deposito` |

Checks antes de commitear: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.

Cosas que conviene saber:

- **`pnpm db:seed` borra la base local.** Solo corre contra `localhost` y nunca con `NODE_ENV=production`.
- **Los tests no necesitan Docker**: corren contra PGlite (Postgres embebido). Cinco archivos de concurrencia sí usan el Postgres de Docker y se saltean solos si está apagado.
- **En Windows, correr `pnpm test` desde PowerShell.** Desde Git Bash, `pnpm exec vitest` no encuentra el runner.
- **Un solo `next dev` por carpeta.** Next no deja levantar dos servidores de desarrollo sobre el mismo directorio.
- **`pnpm start` exige un `SESSION_SECRET` propio**: en producción rechaza el valor de ejemplo.
- **La facturación usa un simulador de ARCA** (`ARCA_MODE=mock`). Los CAE son falsos y los PDF llevan la leyenda de demo. Ver `docs/ARCA.md`.

## Qué está hecho

Todo lo de esta tabla está en `main`, con tests, y pasó por una revisión independiente con sus correcciones.

| Área | Qué hay | Dónde |
|---|---|---|
| Base | Next.js 16, Postgres + Drizzle, migraciones, login con roles | `src/server/db`, `src/server/auth`, `src/proxy.ts` |
| Artículos y precios | ABM, 3 listas por margen, historial de precios, aumento masivo con vista previa | `/admin/articulos`, `src/server/services/pricing.ts` |
| Clientes y proveedores | ABM con validación de CUIT/DNI | `/mostrador/clientes`, `/admin/proveedores` |
| Importador Excel/CSV | Artículos, lista de proveedor, clientes y saldos iniciales (cuenta corriente, stock, acopios), con plantillas | `/admin/importar`, `src/domain/import` |
| Mostrador | Editor de comprobantes por teclado, listado y detalle con todas las acciones | `/mostrador/nuevo`, `/mostrador/comprobantes` |
| Comprobantes | Presupuesto → factura / remito → nota de crédito, con control de cantidades a lo largo de toda la cadena | `src/server/services/documents` |
| Facturación | Factura y nota de crédito A/B contra el simulador de ARCA, estado "pendiente de CAE" con reintento | `src/server/services/documents/fiscal.ts`, `src/server/arca` |
| Stock | Se mueve solo con remitos, anulaciones y devoluciones; nunca con la factura | `src/server/services/stock.ts` |
| Cuenta corriente | Cobros con varios medios de pago aplicados a facturas, saldo a favor, resumen de cuenta | `/mostrador/cuenta-corriente` |
| Acopios | Factura de acopio, entregas parciales, "qué le debemos" por cliente y por artículo | `/mostrador/acopios` |
| Depósito | Pantallas para celular: entregas pendientes, acopios, remitos del día, stock. Sin precios | `/deposito` |
| PDF y WhatsApp | Factura, nota de crédito, remito, presupuesto, recibo y resumen de cuenta; link `wa.me` | `src/server/pdf`, `/documentos/[id]/pdf` |
| Reportes | Ventas por período y deudores, con exportación a CSV | `/admin/reportes` |

El detalle por feature, con ✅ en lo terminado, está en `docs/FEATURES.md`.

**Datos de la demo.** `pnpm db:seed` carga 310 artículos, 5 proveedores, 3 listas, 40 clientes y dos meses de operación simulada creada a través de los servicios reales: unos 1.670 comprobantes (alrededor de 550 facturas, 570 remitos, 515 recibos, 7 notas de crédito), 3 facturas pendientes de CAE y 1 rechazada para mostrar el reintento, 17 clientes con deuda, 6 acopios con entregas parciales y un artículo con faltante. Usa la fecha del día, así que los comprobantes cambian de un día para otro (`DECISIONES.md` 85 y 86).

## Qué falta para cerrar la Vuelta 1

| Tarea | Estado | Qué queda |
|---|---|---|
| T21 — recorrida final y docs | En curso | Recorrer toda la demo en un navegador y corregir lo que aparezca. |

**Sin verificar en un navegador real** (lo cubren tests, pero nadie lo vio en pantalla después de sus últimas correcciones):

- Mostrador: venta de 5 ítems solo con teclado, pregunta de cantidad ambigua (`1.250`), recuperación del carrito al recargar, nota de crédito sobre una factura de acopio.
- Reportes: nunca se abrieron en un navegador; los CSV no se probaron en Excel.
- Depósito: el bloqueo del formulario tras un error de red y la pantalla de "ya estaba registrado".
- Si desapareció el aviso de Next sobre datos sin `Suspense` al navegar entre pantallas.

## Limitaciones conocidas

Cosas que funcionan distinto de lo ideal y están decididas así por ahora. El número remite a `docs/DECISIONES.md`.

- **Precio final exacto (83).** Los precios se guardan sin IVA con 2 decimales, así que un precio final tipeado no siempre se representa exacto: $100 queda en $99,99, y en 1.000 unidades la factura sale por $99.994,40. Solo afecta a precios tipeados a mano en ventas con factura B. Arreglarlo es un cambio de modelo.
- **Crédito de una nota de crédito sobre factura ya pagada (74).** Se muestra como saldo a favor y se descuenta del próximo cobro, pero no se puede aplicar a una factura puntual.
- **Saldo inicial sin comprobante (74).** La deuda importada no es un comprobante, así que no se le puede aplicar un cobro explícitamente ni se envejece en el reporte de deudores.
- **El link al PDF en WhatsApp exige login (63).** Fuera de la red del corralón todavía no sirve.
- **Sin modo offline ni instalación (15).** La app no funciona sin conexión y todavía no tiene el manifest para instalarla como PWA (estaba previsto en la Vuelta 1 y no se hizo).
- **El stock puede quedar negativo (64).** El remito avisa y no bloquea.
- **Sesión (35).** Desactivar un usuario surte efecto cuando vence su sesión (hasta 12 h); no hay límite de intentos de login.
- **ARCA real sin probar.** El cliente de WSAA + WSFE está escrito y apagado; nunca se probó contra ARCA porque no hay certificado. `docs/ARCA.md` lista lo que no se pudo verificar.

## Qué falta después de la Vuelta 1

Depende del cliente:

1. **Relevamiento.** Ver cómo usan Ábaco en el mostrador y responder `docs/PREGUNTAS-CLIENTE.md`. Las más importantes: si el acopio es en unidades o en pesos, qué letra emiten a monotributistas, si los precios los piensan con o sin IVA, si permiten stock negativo.
2. **ARCA en homologación.** Hace falta el certificado. Pasos en `docs/ARCA.md`.
3. **Migración desde Ábaco.** Conseguir las exportaciones de artículos, clientes, saldos y acopios vigentes, y pasarlas por el importador.
4. **Hosting de producción.** A definir.

Fuera del MVP (ver `docs/ROADMAP.md`, fases 2 y 3): compras y recepción, cheques, caja diaria, stock mínimo, inventario físico, libro IVA, pedidos, notas de débito, límite de crédito.

## Dónde está cada cosa

| Archivo | Para qué |
|---|---|
| `CLAUDE.md` | Qué es el producto, stack, reglas de negocio obligatorias y cómo trabajar en el repo. Leerlo primero. |
| `docs/ESTADO.md` | Este archivo. |
| `docs/PLAN-VUELTA-1.md` | Las 21 tareas de la Vuelta 1 con su criterio de terminado. |
| `docs/DECISIONES.md` | Cada decisión tomada y por qué. Las marcadas **[cliente]** hay que confirmarlas. |
| `docs/MODELO-DATOS.md` | Tablas, views y el glosario español → inglés. |
| `docs/FEATURES.md` | Features de Ábaco, prioridad y qué está hecho. |
| `docs/ARCA.md` | Facturación electrónica: simulador, cliente real y cómo activar homologación. |
| `docs/PREGUNTAS-CLIENTE.md` | Lo que hay que preguntar en el relevamiento. |
| `docs/ROADMAP.md` | Fases del proyecto. |

## Reglas que no se negocian

Están completas en `CLAUDE.md`; las que más se rompen sin querer:

- **Idioma.** Código, tablas, columnas, commits y ramas en inglés. Todo lo que ve el usuario en español (Argentina) y centralizado en `src/i18n/es.ts`.
- **Saldos.** Stock, cuenta corriente y acopio pendiente son siempre la suma de movimientos. Nunca un número que se pisa. Las tablas de movimientos no admiten UPDATE ni DELETE.
- **Comprobantes.** Uno autorizado no se edita ni se borra; se anula con nota de crédito. La numeración fiscal la da ARCA.
- **Servicios.** Los comprobantes y movimientos se crean solo a través de `src/server/services/documents`; el lint bloquea importar sus archivos internos desde afuera.
- **Docs.** Todo cambio de alcance, modelo o decisión se refleja en los `.md` en el mismo commit.
