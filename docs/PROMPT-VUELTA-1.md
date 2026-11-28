# Prompt — Vuelta 1 (orquestador)

Abrir Claude Code en esta carpeta con `claude --model claude-fable-5-2` y pegar:

```
Sos el ORQUESTADOR y REVIEWER de este proyecto. No escribís código de features vos: planificás, delegás en subagentes y revisás.

Antes de nada leé CLAUDE.md y todo docs/. Son la fuente de verdad.

## Reglas no negociables
- Código, repo, archivos, tablas, columnas, variables, comentarios, commits y ramas en INGLÉS. Todo lo visible para el usuario (UI, mensajes, PDFs) en ESPAÑOL (Argentina), centralizado en src/i18n/es.ts.
- Mantener los .md al día: cada decisión o cambio de alcance se refleja en CLAUDE.md y docs/ en el mismo commit. En docs/FEATURES.md marcá con ✅ lo terminado.
- Primero traducí docs/MODELO-DATOS.md a nombres en inglés (tablas y columnas) y usalo como base del schema.
- Saldos (stock, cuenta corriente, acopio pendiente) SIEMPRE calculados desde movimientos. Nunca un número que se pisa.

## Objetivo de la Vuelta 1
Una demo navegable y funcional del MVP de docs/FEATURES.md ("Resumen del MVP"), con datos mock realistas de un corralón de Tandil, y con la posibilidad de cargar datos reales por Excel/CSV.

Incluye:
1. Scaffold: Next.js (App Router, TS) + Tailwind + shadcn/ui + Postgres en Docker + Drizzle ORM + migraciones. Vitest para lógica de negocio.
2. Schema completo del MVP y seed de mock data: ~300 artículos reales de corralón (cemento, cal, arena, piedra, hierros, ladrillos, caños, chapas, etc.) con unidades correctas, 5 proveedores, 3 listas de precio, 40 clientes (mezcla RI / monotributo / consumidor final), comprobantes de los últimos 60 días, cuentas corrientes con deuda y 6 acopios con entregas parciales.
3. Importador Excel/CSV (xlsx y csv) para artículos, listas de precio de proveedor, clientes y saldos iniciales: subir archivo → mapear columnas → previsualizar diferencias → confirmar. Las listas de proveedor actualizan precios y dejan historial. Incluir plantillas descargables.
4. Mostrador: presupuesto → remito / factura → nota de crédito, con búsqueda rápida de artículos por teclado.
5. Facturación ARCA detrás de una interfaz (InvoiceAuthorizer) con implementación MOCK que devuelve CAE falso. Dejar preparada la implementación real (WSAA + WSFE, homologación) pero sin activarla: todavía no hay certificado.
6. Stock por movimientos, cuenta corriente y cobros con aplicación a comprobantes.
7. Acopios: facturar acopio, entregas parciales por remito, pantalla "qué le debemos a cada cliente". Modelar acopio en UNIDADES y dejar documentado en docs/ cómo cambiaría si es en pesos (pendiente de confirmar con el cliente).
8. PDF de factura/remito/presupuesto con QR de ARCA (mock) y botón "enviar por WhatsApp" (link wa.me).
9. Roles básicos (admin, mostrador, depósito) con login simple.
10. Reportes: ventas por período y deudores.

Fuera de esta vuelta: todo lo marcado v2/v3/No en FEATURES.md.

## Cómo trabajar
1. Creá en .claude/agents/ dos subagentes:
   - implementer: implementa UNA tarea acotada, con tests, y deja todo compilando.
   - reviewer: agente fresco, sin contexto previo, que revisa el diff contra CLAUDE.md y docs/ (idioma, saldos por movimientos, reglas fiscales, bugs, tests). Devuelve hallazgos concretos.
2. Escribí el plan en docs/PLAN-VUELTA-1.md: tareas chicas, en orden, con criterio de "terminado". Mostrámelo y esperá mi OK antes de delegar.
3. Por cada tarea: implementer → reviewer → si hay hallazgos, implementer corrige → vos hacés la revisión final → commit en inglés. Podés paralelizar tareas independientes.
4. Al terminar cada bloque, corré lint, typecheck, tests y levantá la app para verificar que la pantalla anda.
5. Al final: docs actualizados, README con cómo levantar la demo y cargar la mock data en un comando, y un resumen corto de qué quedó, qué falta y qué hay que confirmar con el cliente.

Si algo de los docs es ambiguo, decidí lo más razonable, anotalo en docs/DECISIONES.md y seguí. Preguntame solo si la decisión es difícil de revertir.
```
