# Ideas nuevas (lo que Ábaco no tiene)

Para completar juntos. Cada idea: problema que resuelve · cómo · prioridad.

- **Procesos típicos guardados para automatizar**: registrar las secuencias que el mostrador repite (ej. armar el mismo pedido para un constructor, aumentar un proveedor y reimprimir lista, cerrar el día) y poder guardarlas como un proceso de un clic.

## Asistente proactivo (agente de chat + bandeja "Hoy")

Idea del 2026-12-05. **El asistente (chat, comandos, redacción con IA, notas y rutinas) no está en el alcance del MVP** y se valida en el relevamiento (ver `PREGUNTAS-CLIENTE.md`, sección "Asistente y mensajes"). **La bandeja "Hoy" por reglas fijas, sin IA, se hizo por adelantado como pieza de la demo** y ya es la pantalla de inicio del mostrador y de administración (`DECISIONES.md` 94). Los costos son estimaciones con precios de diciembre 2026 y supuestos de volumen sin confirmar.

**Problema que resuelve:** Ábaco muestra datos y el usuario tiene que ir a buscarlos. La idea es que el sistema traiga el trabajo ya armado: qué reclamar, qué actualizar, qué pedir, con el mensaje o el comprobante en borrador.

**Prioridad:** alta como diferenciador, después del relevamiento y de cerrar el MVP.

**Hecho para la demo (2026-12-05, ajustado el 2026-12-06):** la bandeja "Hoy" sin IA, con reglas fijas, WhatsApp por link y descartes guardados en el navegador (`DECISIONES.md` 94). Falta: chat, notas por cliente, aprender por descarte, aumento de proveedor contra presupuestos abiertos, stock que se termina, cierre del día y redacción con IA.

### Cómo

- **Bandeja "Hoy" como pantalla de inicio**: 5 a 8 propuestas por día, ordenadas por plata en juego. Cada una se aprueba, edita o descarta con un clic.
- **Chat y barra de comandos (Ctrl+K)** visibles en toda la app, para consultas ("¿quién me debe más de 30 días?") y tareas ("haceme un remito de 20 bolsas de cemento para Pérez"). No reemplaza el flujo de teclado del mostrador.
- **Disparadores por reglas, no por modelo**: las alertas salen de consultas SQL programadas. El modelo solo redacta la propuesta. Así ser proactivo casi no suma costo.
- **El agente usa los servicios que ya existen** como herramientas, con los permisos del usuario logueado. Todo lo que escribe queda en borrador y lo confirma una persona. Una factura nunca sale a ARCA sin confirmación humana.
- **Rutinas guardadas** = un prompt más un horario, sobre las mismas herramientas (ej. resumen de la mañana, cierre del día). El agente no genera ni ejecuta código propio.
- **Notas como memoria del negocio**: notas sobre un cliente o comprobante ("Pérez paga los viernes", "a García no fiarle más de $500.000") que el agente tiene en cuenta al proponer; recordatorios dictados ("el jueves viene el camión de ladrillos") que aparecen ese día en la bandeja.
- **Aprende por descarte**: un tipo de alerta que siempre se descarta se deja de proponer.

### Propuestas que aparecerían en la bandeja

- **Deudas**: cliente que pasó los días de plazo, con el mensaje de reclamo listo.
- **Presupuestos sin cerrar**: presupuesto de hace N días sin respuesta, con seguimiento propuesto.
- **Aumento de proveedor**: qué artículos hay que actualizar y qué presupuestos abiertos quedan con margen bajo.
- **Acopios**: acopio viejo sin retirar; stock que no alcanza para cubrir los acopios pendientes.
- **Stock**: artículo que se termina en pocos días al ritmo de venta, con pedido sugerido al proveedor.
- **Clientes que se enfrían**: comprador habitual que dejó de venir.
- **Cierre del día**: caja, facturas pendientes de CAE, remitos a entregar mañana.

### Mensajes a clientes

- **Etapa 1 — link de WhatsApp (gratis)**: el agente redacta, el usuario hace clic y se abre WhatsApp Web con el texto cargado, desde el número del corralón. No requiere alta en Meta ni plantillas aprobadas. Alcanza mientras una persona apruebe cada envío.
- **Etapa 2 — API de WhatsApp (Meta Cloud API directo)**: solo si hacen falta envíos sin intervención (ej. recordatorios automáticos). Requiere un número dedicado, verificación del negocio y plantillas aprobadas por Meta. Evitar Twilio y otros intermediarios: suman un cargo por mensaje sobre la tarifa de Meta.
- **Mail**: para resúmenes de cuenta y comprobantes en PDF.
- **Búsqueda de leads**: descartada por ahora; un corralón vende por cercanía y relación.

### Costos estimados (USD por mes)

Supuestos: 5 usuarios, ~5.000 interacciones de chat al mes (~20k tokens de entrada y ~1k de salida cada una), ~750 propuestas proactivas al mes, ~300 mensajes a clientes al mes.

| Componente | Opción elegida | Costo mensual |
|---|---|---|
| Modelo para chat | Claude Haiku 5.5 (US$0,10 / US$0,50 por millón de tokens) | ~12 |
| Modelo para propuestas proactivas | Ídem | ~1 |
| WhatsApp etapa 1 | Link de WhatsApp | 0 |
| WhatsApp etapa 2 | Meta directo: ~US$0,026 por mensaje de utilidad, ~US$0,062 de marketing (Argentina, desde 2026-10-01) | ~8 a 19 |
| Mail | Amazon SES (~US$0,10 cada 1.000) o plan gratis de Resend | ~0 |
| **Total etapa 1** | | **~13** |
| **Total etapa 2** | | **~21 a 32** |

- Con Twilio, la etapa 2 suma US$0,005 por mensaje (~1,5 al mes con 300 mensajes).
- Las tarifas de Meta salen de agregadores, no de la página oficial de Meta: confirmar antes de decidir. Qué plantilla cuenta como utilidad o marketing lo decide Meta al aprobarla.
- El hosting de la app no está incluido (a definir, ver `CLAUDE.md`).
- **Modelo local en mini PC: descartado.** Un equipo de ~US$2.000 atiende a pocos usuarios a la vez y no se amortiza contra ~US$13 al mes de API.
- **APIs chinas (DeepSeek, Qwen): descartadas por ahora.** No son más baratas que Haiku 5.5 y los datos de clientes saldrían a servidores en China. El proveedor queda detrás de una interfaz para poder cambiarlo.
