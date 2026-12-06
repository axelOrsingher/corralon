# Preguntas para el relevamiento

## Dolor actual
- ¿Qué les anda mal de Ábaco puntualmente? (lentitud, cortes, errores, soporte, precio)
- ¿Qué funciones de Ábaco usan todos los días? ¿Cuáles nunca?
- ¿Qué hacen hoy por fuera del sistema (Excel, cuaderno, WhatsApp)?

## Operación
- ¿Cuántas personas usan el sistema? ¿Cuántas PCs? ¿Usan celular o tablet?
- ¿Tienen más de un depósito o sucursal?
- ¿Facturan A y B? ¿Punto de venta electrónico ya dado de alta en ARCA?
- ¿Qué letra le emiten hoy a un monotributista, A o B? (confirmar con el contador; ver `DECISIONES.md`)
- ¿La mercadería sale siempre con remito, o la factura de mostrador ya descuenta stock?
- ¿Se permite entregar con stock negativo (entregan antes de cargar la compra)? Si no hay stock, ¿el remito se bloquea o solo avisa? Hoy el sistema deja y avisa (`DECISIONES.md` 64).
- Cuando el cliente devuelve mercadería con una nota de crédito, ¿después se le puede volver a entregar esa misma mercadería dentro de la misma venta (cambio por otra igual), o una devolución cierra esa parte y una nueva entrega es una venta nueva? Hoy el sistema no la re-entrega: hace falta una venta nueva (`DECISIONES.md` 49 y 64).
- ¿Los precios los piensan con IVA incluido o sin IVA?
- ¿Cuántos comprobantes por día, más o menos?
- ¿Cómo se les corta internet y qué hacen cuando pasa?

## Acopios
- ¿El acopio congela precio (le debo 200 bolsas) o es un saldo en pesos?
- ¿Cuántos acopios activos tienen hoy?
- ¿Se puede cambiar un artículo acopiado por otro?
- Cuando un cliente compró el mismo artículo en acopio en dos facturas a precios distintos y pide la devolución de lo que no retiró, ¿hoy cómo lo reintegran: a qué precio? (El sistema imputa las entregas primero al saldo inicial y después a la factura más vieja, así que la nota de crédito sale sobre la factura más nueva; ver decisión 70.)
- Si el cliente devuelve mercadería que ya retiró de un acopio, ¿vuelve a quedar como acopio pendiente o se le reintegra la plata? (Hoy: se anula el remito de entrega y queda pendiente otra vez; después se puede acreditar.)

## Precios
- ¿Cuántos artículos activos? ¿Cuántos proveedores?
- ¿Cada cuánto cambian precios? ¿En qué formato mandan las listas (Excel, PDF, web)?
- ¿Cuántas listas de precio manejan (contado, cuenta corriente, mayorista)?
- ¿Usan bonificaciones por cliente o por cantidad?
- A consumidor final, ¿necesitan que el precio con IVA que se tipea en el mostrador salga EXACTO en la factura (precios "redondos": $ 100, $ 15.000)? Hoy el precio se guarda sin IVA con 2 decimales y no todo precio con IVA se puede representar: tipeado $ 100 al 21 % → neto 82,64 → se factura $ 99,99 por unidad; con 1.000 unidades el renglón da $ 99.994,40 en vez de $ 100.000 (la diferencia crece con la cantidad). La pantalla lo avisa en el momento. Si lo necesitan exacto, hace falta guardar el precio unitario con 4 decimales o renglones en base al precio con IVA (cambio de base de datos; ver `DECISIONES.md` 77 y 83).
- En artículos que se venden por kg, metro o m³, ¿cómo tipean los decimales en el mostrador, con coma o con punto? Hoy "1.250" en esos artículos pregunta "¿1,25 o 1.250?" (Enter otra vez = 1.250); en bolsas, unidades y barras "1.250" es siempre mil doscientos cincuenta (`DECISIONES.md` 77).

## Cobranza
- ¿Cuánta venta es a cuenta corriente?
- ¿Reciben cheques? ¿Echeqs?
- ¿Mandan resúmenes de cuenta a los clientes?
- Cuando se hace una nota de crédito sobre una factura que el cliente ya pagó, ¿le devuelven la plata o le queda a cuenta para la próxima compra? Hoy el sistema lo muestra como "saldo a favor" y lo descuenta de lo que hay que cobrar, pero todavía no se puede aplicar a una factura puntual ni registrar una devolución (DECISIONES 74).
- Los saldos iniciales que traigamos de Ábaco, ¿alcanza con un número por cliente o necesitan ver qué facturas viejas los forman? (Hoy un cobro sin aplicar cancela primero ese saldo inicial; para aplicarle cobros a mano hace falta cargarlo como comprobante, DECISIONES 74.)
- En el reporte de deudores, la deuda que traigamos como saldo inicial (sin factura) hoy aparece aparte como "deuda sin comprobante", sin antigüedad: no cae en las columnas 61–90 ni +90 días. ¿Les sirve así o quieren que se envejezca por la fecha en que se cargó (o por una fecha que nos pasen de Ábaco)? (DECISIONES 86.) Lo mismo afecta a la bandeja "Hoy": sin antigüedad, esa deuda nunca aparece como "Cobranza", así que recién migrados la deuda vieja traída de Ábaco no se reclama desde la bandeja (DECISIONES 94).
- ¿Registran cobros con fecha atrasada? El sistema permite hasta 30 días atrás y nunca una fecha futura (un cheque diferido se registra el día que lo reciben). ¿Les alcanza?

## Asistente y mensajes (idea, ver `IDEAS.md`)
- ¿Hoy le escriben a los clientes por WhatsApp? ¿Desde qué número (el del local, celulares personales)? ¿Cuántos mensajes por semana, más o menos?
- ¿Reclaman deudas por WhatsApp, por teléfono o en persona? ¿Quién lo hace y cada cuánto?
- ¿Hacen seguimiento de los presupuestos que no se cerraron?
- ¿Qué miran primero cuando abren el sistema a la mañana? ¿Qué les gustaría que les avise solo?
- ¿Aceptarían que algún mensaje salga automático (ej. recordatorio de deuda), o quieren aprobar cada uno?
- ¿Dónde anotan hoy las cosas de cada cliente ("paga los viernes", "no fiarle más de tanto")?

## Migración
- ¿Ábaco les deja exportar artículos, clientes, saldos y acopios? ¿En qué formato?
- ¿Hasta qué fecha tienen contrato / cuándo podrían darlo de baja?
