# Estado del proyecto

**Última actualización: 2026-12-06.** Este archivo dice dónde estamos y qué falta. Se actualiza en el mismo commit que cada cambio (ver "Cómo trabajar" en `CLAUDE.md`). Si algo de acá no coincide con el código, el código manda y este archivo está desactualizado: corregilo.

## En una frase

La demo del MVP (Vuelta 1) está completa: 21 de 21 tareas del plan cerradas (la última, T21, recorrida final y docs, se cierra con el commit de sus correcciones y de la revisión). Todavía **no hubo relevamiento con el cliente**: todo lo marcado "a confirmar" sigue abierto.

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
| Bandeja "Hoy" | Inicio de mostrador y administración: hasta 8 propuestas por reglas fijas (sin CAE, deudas de más de 30 días, presupuestos sin respuesta, faltantes y acopios quietos, clientes que dejaron de comprar), con WhatsApp ya redactado y descartar por día. Sin IA; no es un feature de Ábaco (`DECISIONES.md` 94) | `/mostrador`, `/admin`, `src/server/services/today.ts` |

El detalle por feature, con ✅ en lo terminado, está en `docs/FEATURES.md`.

**Datos de la demo.** `pnpm db:seed` carga 310 artículos, 5 proveedores, 3 listas, 40 clientes y dos meses de operación simulada creada a través de los servicios reales: unos 1.670 comprobantes (alrededor de 550 facturas, 570 remitos, 515 recibos, 7 notas de crédito), 3 facturas pendientes de CAE y 1 rechazada para mostrar el reintento, 17 clientes con deuda, 6 clientes con acopio y entregas parciales (5 con saldo pendiente: uno ya retiró todo) y un artículo con faltante. Usa la fecha del día, así que los comprobantes cambian de un día para otro (`DECISIONES.md` 85 y 86).

## Cierre de la Vuelta 1

| Tarea | Estado | Qué quedó |
|---|---|---|
| T21 — recorrida final y docs | Hecha | Se recorrió la demo en un navegador y se corrigió lo encontrado (`DECISIONES.md` 87–92). La revisión independiente encontró que la regla de "volver a facturar" después de una nota de crédito estaba mal en los dos sentidos; se reescribió en un solo lugar (`DECISIONES.md` 87) y las listas usan la misma regla que el detalle. Una segunda recorrida (PR #1, integrada el 2026-12-05) revisó reportes, detalle de comprobante y depósito en 1500, 1024 y ~400 px de ancho y sumó las vistas para pantallas angostas (`DECISIONES.md` 93). |

**Verificado en el navegador durante la recorrida (2026-11-30):** presupuesto de 6 renglones → F4 en el detalle → F4 en el editor → factura de contado con entrega: el resultado completo queda en pantalla con links al recibo y al remito (antes lo tapaba "No queda nada…"); NC parcial con devolución sobre esa factura (Alt+N): el remito muestra "Facturado" completo, no ofrece "Facturar" y no aparece en "remitos sin facturar"; detalle de una factura de acopio con retirado / acreditable / reservado; filtros que se actualizan al navegar (ventas "Últimos 60 días", comprobantes "Ver pendientes"); deudores sin scroll horizontal; navegación por links entre las tres áreas sin el aviso de Next de datos sin `Suspense` (ni en el log del servidor ni en la consola); primer login con build de producción: 1,4 s hasta `/mostrador` (el "Cargando…" largo era la compilación de `next dev`).

**Segunda recorrida (PR #1, hecha sobre el `main` anterior a las correcciones de la 92).** Se verificó en el navegador, en 1500, 1024 y ~400 px: login de los tres roles; venta de varios ítems solo con teclado (`5*CÓDIGO`, búsqueda, Enter → cantidad → Enter); la pregunta de cantidad ambigua en m³; facturación B con F4 (cobro y remito en un paso); aviso de cambios sin guardar y recuperación del carrito al volver a la página; nota de crédito sobre factura de acopio (solo deja acreditar lo no retirado, baja el saldo del acopio, y en una ya retirada no deja acreditar nada); reportes (inicio, ventas por período y deudores) y el contenido de los CSV (BOM UTF-8, `;`, coma decimal, fechas dd/mm/aaaa); inicio del depósito, acopios y una entrega en pantalla de celular con corte de red simulado (el remito se registra, el formulario queda bloqueado y al reintentar muestra "ya estaba registrado" sin duplicar). Lo que encontró y quedó después de integrarla con la 92 (`DECISIONES.md` 93):

- Deudores y detalle de comprobante: en pantallas angostas (celular, o tablet con la barra lateral), una tarjeta por cliente o por renglón con todos los datos rotulados; en el detalle, las mismas columnas de estado que la tabla ("Se puede acreditar" incluida). El corte depende del ancho del contenedor (container queries), no del de la pantalla. En la compu, la tabla de deudores y las columnas del detalle de la 92, sin cambios.
- Depósito: el aviso de error de la entrega va en la barra fija de abajo, justo arriba de "Entregar", y se ve sin bajar.
- Reportes: el número de las tarjetas KPI es un poco más chico hasta 1536 px y las de ventas van de a 3, para que un importe largo no se salga de la tarjeta.
- Seed: "6 clientes con acopio" contra los 5 de la app no era un error (uno ya retiró todo); el resumen ahora muestra los dos números.
- Ya resueltos por la 92 de otra forma: los montos que se partían en dos renglones (espacio no separable), "Pendiente: acreditar N" (columna "Se puede acreditar" aparte) y el "Entregado" en 0 de una factura de acopio (columnas Retirado / Se puede acreditar ahora / Reservado).

**Sin verificar en un navegador real** (lo cubren tests, pero nadie lo vio en pantalla después de sus últimas correcciones):

- Mostrador: "Eliminar borrador" y Alt+Z para deshacer un descarte; pregunta de cantidad ambigua (`1.250`), recuperación del carrito al recargar y formato del precio tipeado al salir de la celda; el foco después de que un formulario de filtros con clave se vuelve a montar.
- Anular presupuesto y recibo con el diálogo de motivo, y el bloque "Anulado por … el …" del detalle.
- "Facturar" en el detalle de un remito cuya factura se acreditó sin devolución (regla nueva de la revisión, `DECISIONES.md` 87): verificado con tests y con la página contra la base de la demo, no recorriendo la pantalla.
- Reportes: los CSV no se abrieron en Excel de verdad.
- Depósito: la pantalla después de entregar todo lo que quedaba (el bloqueo tras un error de red y "ya estaba registrado" los vio la segunda recorrida; la 92 no cambió esa lógica).
- Instalar la app como PWA desde Chrome (el manifest y los íconos se sirven sin login; no se probó el diálogo de instalación).

## Limitaciones conocidas

Cosas que funcionan distinto de lo ideal y están decididas así por ahora. El número remite a `docs/DECISIONES.md`.

- **Precio final exacto (83).** Los precios se guardan sin IVA con 2 decimales, así que un precio final tipeado no siempre se representa exacto: $100 queda en $99,99, y en 1.000 unidades la factura sale por $99.994,40. Solo afecta a precios tipeados a mano en ventas con factura B. Arreglarlo es un cambio de modelo.
- **Crédito de una nota de crédito sobre factura ya pagada (74).** Se muestra como saldo a favor y se descuenta del próximo cobro, pero no se puede aplicar a una factura puntual.
- **Saldo inicial sin comprobante (74).** La deuda importada no es un comprobante, así que no se le puede aplicar un cobro explícitamente ni se envejece en el reporte de deudores.
- **El link al PDF en WhatsApp exige login (63).** Fuera de la red del corralón todavía no sirve. Sin `APP_BASE_URL` el mensaje no lleva link y lo dice: informa número, fecha y total y ofrece la copia impresa (92). Los teléfonos fijos se tratan como si tuvieran WhatsApp (decisión de T15): el link se arma igual.
- **Instalable, sin modo offline (15, 90).** La app tiene manifest e íconos y se puede instalar como PWA, pero no hay service worker: sin conexión no funciona.
- **Aviso de Turbopack en desarrollo.** Durante la recorrida `next dev` registró una vez un pánico interno de Turbopack ("CJS module can't be async") al recompilar después de muchos cambios seguidos; se recuperó solo en la compilación siguiente. No pasa en `pnpm build`.
- **El stock puede quedar negativo (64).** El remito avisa y no bloquea.
- **Devoluciones cruzadas (87).** Una devolución se controla contra lo entregado en toda la línea, no contra un remito puntual: mercadería entregada por un remito del presupuesto se puede devolver con la NC de otra factura del mismo presupuesto mientras ese remito también se factura. Cerrarlo exige atar cada devolución a un remito.
- **Bandeja "Hoy" (94).** Lo descartado se guarda en el navegador por día: otra PC no lo ve y no queda registro de quién lo resolvió. Ningún mensaje sale solo; el WhatsApp se abre con el texto y lo envía la persona. Nunca propone al "Consumidor Final". Un cliente con cualquier comprobante en las últimas 3 semanas (remito, entrega de acopio, presupuesto, factura pendiente de CAE) no figura como "dejó de comprar", y una factura anulada del todo por nota de crédito no cuenta como compra. Un presupuesto vale hasta 7 días después de su fecha, ese día incluido (uno del 1 vale hasta el 8 y vence el 9); vencido, se sigue proponiendo hasta los 14 días, pero el mensaje ofrece actualizarlo a precios de hoy en vez de repetir el total. **La deuda cargada como saldo inicial no dispara "Cobranza"** (no tiene factura ni antigüedad): recién migrados de Ábaco, la deuda vieja no aparece en la bandeja hasta definir cómo envejecerla (pregunta de la decisión 86). Cada regla lee hasta 10 candidatos; si hay más, el pie dice "Hay más propuestas" sin número. "Último movimiento" de un acopio es el mismo en la bandeja y en el listado de acopios: la fecha del comprobante de cada movimiento, y el día de la anulación para una entrega anulada.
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
