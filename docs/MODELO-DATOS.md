# Modelo de datos (borrador)

Regla de oro: los saldos (stock, cuenta corriente, acopio pendiente) **se calculan sumando movimientos**. Nada se pisa.

Los nombres de tablas, columnas y valores de enums van en inglés (ver `CLAUDE.md`). Al final hay un glosario español → inglés.

```
company                  id, legal_name, tax_id (CUIT), vat_condition, arca_point_of_sale, cert_ref,
                         monotax_invoice_letter (A|B, default A), address, gross_income_number (IIBB),
                         activity_start_date (inicio de actividades; los tres para el PDF, null si falta)
users                    id, name, email, password_hash, role (admin|counter|warehouse), active

categories               id, name, parent_id
units                    id, code (u, bag, m3, m2, m, kg, bar, l), name
articles                 id, code (único sin distinguir mayúsculas: índice sobre lower(code)),
                         description, category_id, unit_id, supplier_id,
                         supplier_code, vat_rate, cost, active
price_lists              id, name (contado, cta cte, mayorista...), type (margin|fixed), default_margin
prices                   id, article_id, price_list_id, price, valid_from
price_history            id, article_id, price_list_id (null = cost), old_price, new_price,
                         user_id, source (manual|import|bulk), created_at
price_list_imports       id, supplier_id, file_name, row_count, applied_at, user_id

suppliers                id, legal_name, tax_id, phone, email
customers                id, legal_name, doc_type (cuit|dni), doc_number, vat_condition
                         (vat_registered|monotax|final_consumer|vat_exempt), address, phone,
                         email, price_list_id, credit_limit, active

documents                id, type (quote|order|delivery_note|invoice|credit_note|debit_note|receipt),
                         letter (A|B|X), point_of_sale, number, date, customer_id, user_id,
                         status (draft|issued|pending_cae|authorized|voided),
                         cae, cae_due_date, net_amount, vat_amount, total,
                         origin_id (documento del que sale), is_stockpile (bool),
                         notes (observaciones, null si vacío),
                         returns_goods (bool, solo notas de crédito: devuelve mercadería),
                         payment_term (cash|account, solo facturas; null en el resto),
                         cash_payments (jsonb, solo facturas de contado: medios de pago de la venta
                         para el recibo automático; null = efectivo por el total)
document_items           id, document_id, article_id, description, quantity, unit_id,
                         unit_price, discount_pct, vat_rate, subtotal,
                         origin_item_id (ítem del documento de origen del que se copió)
document_sequences       type, letter, point_of_sale (PK compuesta), last_number
document_authorization_attempts
                         id, document_id, point_of_sale, voucher_type (CbteTipo de ARCA), number,
                         issue_date, request (jsonb: el pedido tal cual se mandó),
                         outcome (sent|authorized|rejected|unavailable|not_sent),
                         verification (ours|other|absent: qué dijo la consulta posterior),
                         unavailable_reason, detail, errors (jsonb), observations (jsonb), cae,
                         authorizer (mock|real), environment (homologation|production, null = mock),
                         user_id, created_at, resolved_at
fiscal_sequence_leases   point_of_sale, voucher_type (PK compuesta), holder, expires_at
                         (lock entre procesos de la secuencia de ARCA, no es un saldo)
arca_mock_sequences      point_of_sale, voucher_type (PK), last_number, last_issue_date   (solo mock)
arca_mock_vouchers       point_of_sale, voucher_type, number (PK), issue_date, customer_doc_type,
                         customer_doc_number, total, net_taxed, vat, cae, cae_due_date    (solo mock)

stock_movements          id, article_id, quantity (+/-), document_id,
                         reason (delivery_note|purchase|adjustment|return|opening), created_at
account_movements        id, customer_id, amount (+ debe / - haber), document_id, created_at
stockpile_movements      id, customer_id, article_id, quantity (+ al autorizar factura de acopio o
                         saldo inicial / - al entregar o al autorizar su NC / + al anular una entrega),
                         document_id (factura, NC o remito de acopio; null = saldo inicial), created_at

payments                 id, receipt_id (documents.id), method (cash|transfer|check|card), amount, reference
payment_applications     id, receipt_id (documents.id), document_id, amount
audit_log                id, user_id, entity, entity_id, action, data (jsonb), created_at
```

Implementado en `src/server/db/schema/` (Drizzle); las migraciones de `src/server/db/migrations/` se generan con `pnpm db:generate`, más bloques de SQL a mano al final de `0000_init.sql` (triggers de solo-inserción de los movimientos) , de `0002_documents_item_origin_notes_guards.sql` (triggers de comprobantes) de `0003_invoicing.sql` (el guard de comprobantes también congela `returns_goods` y `payment_term`; guard del log de intentos), de `0004_receipts.sql` y de `0005_stockpiles_attempt_authorizer.sql` (la respuesta de un intento queda fija; un `pending_cae` solo pasa a `authorized` o `voided`), que Drizzle no modela. Todas las tablas tienen además `created_at`. Los enums de Postgres se arman con las tuplas de `src/domain/types.ts`: los literales se definen en un solo lugar.

Views (reales en Postgres, tipadas en Drizzle con `pgView`):
- `current_stock (article_id, quantity)` = suma(`stock_movements`) por artículo. Una fila por artículo; `0.000` si no tiene movimientos.
- `account_balances (customer_id, balance)` = suma(`account_movements`) por cliente. Una fila por cliente; `0.00` si no tiene movimientos. Positivo = el cliente debe.
- `pending_stockpile (customer_id, article_id, quantity)` = suma(`stockpile_movements`) por cliente y artículo. Solo pares con algún movimiento: sin movimientos no hay fila; entregado por completo queda en `0.000`.

Las tablas de movimientos (`stock_movements`, `account_movements`, `stockpile_movements`) son **solo-inserción y la base lo impone**: un trigger `BEFORE UPDATE OR DELETE` en cada una (`<tabla>_append_only`) levanta una excepción (`DECISIONES.md` 27). Un error se corrige con un movimiento compensatorio. Un movimiento nunca es cero. `document_id` null = movimiento sin comprobante (saldo inicial, ajuste).

`stock_movements` (T12, `DECISIONES.md` 64): un remito emitido escribe un movimiento `delivery_note` negativo por ítem; anularlo escribe el mismo movimiento con signo positivo (mismo motivo y `document_id`); una nota de crédito con `returns_goods` escribe un `return` positivo por ítem cuando se autoriza. La factura no mueve stock.

`document_sequences` es el contador de la numeración interna (presupuestos, remitos, recibos; `DECISIONES.md` 11 y 23). Es el único número que se pisa: un contador no es un saldo. Se incrementa con `INSERT ... ON CONFLICT DO UPDATE SET last_number = last_number + 1 RETURNING` dentro de la transacción del comprobante, que bloquea la fila hasta el commit. Facturas y notas de crédito no lo usan: las numera el autorizador.

`documents`: único por `(type, letter, point_of_sale, number)` cuando `number` no es null (borradores y facturas `pending_cae` no tienen número). `customer_id` es obligatorio (`DECISIONES.md` 25). Cuánto de un comprobante ya se facturó, acreditó o entregó tampoco se guarda: cada ítem copiado apunta a su ítem de origen (`document_items.origin_item_id`, índice `document_items_origin_item_id_idx`) y lo convertido se suma sobre los ítems que descienden de cada renglón, en toda la cadena; lo que queda es el mínimo sobre el renglón y sus ancestros (`ConversionChain`, `getConversionStatus`, `DECISIONES.md` 49).

**Solo los borradores cambian y la base lo impone** (`DECISIONES.md` 57): el trigger `document_items_draft_only` rechaza `UPDATE`/`DELETE` de ítems de un comprobante que no está en `draft`; `documents_guard` rechaza borrar un comprobante que no es borrador, volverlo a `draft`, salir de `authorized`/`voided` y, fuera de borrador, cambiar tipo, letra, punto de venta, cliente, usuario, importes, origen, acopio u observaciones; número y fecha solo cambian mientras está `pending_cae`, y el CAE no cambia una vez `authorized`. Desde la migración 0003 también quedan fijos `returns_goods` y `payment_term`, y desde la 0004 `cash_payments`.

**Acopios (T17, `DECISIONES.md` 69 a 71):** una factura de acopio (`is_stockpile`) escribe +cantidad por artículo en `stockpile_movements` al **autorizarse** (hook registrado `stockpile`) y no mueve stock; su NC, −cantidad al autorizarse, y nunca más que lo pendiente. Un remito de entrega contra acopio es un `delivery_note` con `is_stockpile = true` y **sin `origin_id`**: el pendiente es un pozo por cliente + artículo; escribe en la misma transacción −cantidad en `stockpile_movements` y la salida de stock. Qué factura sigue "abierta" se calcula al mostrar (entregas imputadas a lo más viejo), no se guarda.

**Cobros (T16, `DECISIONES.md` 66 y 67):** un recibo es un `documents` de tipo `receipt` con sus `payments` y `payment_applications` y un único movimiento −total en `account_movements` (al anularlo, otro +total). `payments` y `payment_applications` son **solo-inserción** (triggers `payments_append_only` / `payment_applications_append_only`, migración 0004): un recibo anulado conserva sus filas y todo cálculo lo excluye. Lo adeudado de una factura no se guarda: total − notas de crédito autorizadas contra ella − aplicaciones de recibos no anulados.

**Facturación (T11, `DECISIONES.md` 58):** una factura o nota de crédito `pending_cae` lleva en `number` el número del intento cuya respuesta no se conoce (o null si todavía no se mandó nada); `documents_voided_fiscal_without_number` impide que una fiscal anulada (rechazada por ARCA) conserve número: el número se libera y lo toma el siguiente. `document_authorization_attempts` es el log de cada intento: se inserta y se commitea **antes** de llamar a ARCA (con el pedido entero) y después se completa la respuesta; su trigger `document_authorization_attempts_guard` no deja borrar filas ni cambiar el intento (comprobante, número, fecha, pedido, usuario), y una verificación no se cambia una vez escrita. `fiscal_sequence_leases` serializa "último autorizado → autorizar" por (punto de venta, tipo de ARCA). `arca_mock_*` es el lado de ARCA del autorizador mock (demo): nada de la app lo lee salvo el mock, y no se deriva de `documents`.

Restricciones CHECK (`DECISIONES.md` 32):
- `documents`: si `status = authorized` tiene `cae` y `number`; `letter` es A o B para `invoice` / `credit_note` / `debit_note` y X para los demás tipos; `returns_goods` solo en `credit_note`, `payment_term` solo en `invoice`; una fiscal `voided` no tiene `number`.
- `document_authorization_attempts`: salvo `not_sent`, tiene `number`, `issue_date` y `request`.
- `document_items`: `quantity > 0`, `unit_price >= 0`, `discount_pct` entre 0 y 100.
- `payments.amount > 0`, `payment_applications.amount > 0`, `document_sequences.last_number >= 0`.
- `documents.cash_payments` solo en una factura con `payment_term = cash` (`documents_cash_payments_cash_invoice`).
- `stock_movements.quantity`, `account_movements.amount`, `stockpile_movements.quantity` distintos de 0.
- `categories.parent_id <> id`.

`users.email` es único sin distinguir mayúsculas (índice único sobre `lower(email)`).

`prices`: una fila por (artículo, lista, `valid_from`); el vigente es el de `valid_from` más reciente que no esté en el futuro (`valid_from <= now()`); una fila con fecha futura es un precio programado (`DECISIONES.md` 26).

Tipos: importes `numeric(14,2)`, cantidades `numeric(14,3)`, porcentajes `numeric(6,2)`. Precios y costos se guardan **sin IVA**. En TypeScript los `numeric` son `string`.

## Acopio: unidades vs. pesos (a confirmar con el cliente)

La Vuelta 1 modela el acopio **en unidades** (T17, `DECISIONES.md` 12 y 69 a 71): al autorizar una factura de acopio se suma la cantidad por artículo en `stockpile_movements`; cada remito de entrega la resta; la nota de crédito revierte solo lo no retirado. El cliente tiene congelado "200 bolsas de cemento", no un importe; el pendiente es un pozo por cliente + artículo.

Si el cliente confirma que el acopio es un **saldo en pesos**, esto es exactamente lo que cambia de lo construido:

- **Tabla y vista:** `stockpile_movements` deja `article_id` / `quantity` y pasa a `amount` (+ al autorizar la factura de acopio, − al entregar, − al autorizar su NC). `pending_stockpile` pasa a un saldo por cliente (como `account_balances`). Migración nueva; los movimientos en unidades existentes habría que valorizarlos una vez (a qué precio: a definir).
- **Hook `stockpileHook`** (src/server/services/documents/stockpiles.ts): escribe el total (o el neto) de la factura / NC en vez de cantidades por artículo.
- **`issueStockpileDelivery`:** valoriza cada renglón al **precio del día de la lista del cliente** (`resolveItems` / `getCurrentPrices`) y descuenta ese importe; el control `stockpile_delivery_exceeds_pending` pasa a comparar importes (`availableStockpile` y `assertWithinPending`), y hay que decidir qué pasa si el saldo no alcanza (la diferencia a cuenta corriente con una factura, o se rechaza). El remito tendría precios (hoy van en 0). `voidStockpileDelivery` revierte el importe.
- **NC sobre factura de acopio:** `assertStockpileRules`, `stockpileCreditLines` / `stockpileTotalCreditSelection` y `capCreditToPending` limitan por importe pendiente en vez de por artículo.
- **Lecturas** (src/server/services/stockpiles.ts): `getCustomerStockpile` deja el detalle por artículo y muestra saldo y movimientos en pesos; `listPendingByArticle` (debemos vs. stock) **deja de existir** (en pesos no se sabe qué artículos se van a retirar); `listCustomersWithStockpile` muestra el saldo en vez de artículos y valuación. `allocateStockpileSources` imputa importes.
- **Pantallas:** `/mostrador/acopios` (sin pestaña "Por artículo"), `/mostrador/acopios/[cliente]` (saldo en pesos) y el formulario `StockpileDeliveryForm` (elegir artículos y cantidades libremente, mostrando el importe al precio de hoy). El bloque del PDF "Saldo pendiente luego de esta entrega" pasa a un importe (`stockpileBalanceAfter` en src/server/pdf/load.ts).
- **Factura de acopio:** podría ser un único concepto "anticipo de materiales" en lugar de artículos (hoy exige artículos); y definir si el saldo se ajusta por inflación.
- **`ConversionChain` (`stockpiled`)** deja de hacer falta si la factura de acopio ya no lleva los artículos del presupuesto.

No cambian: facturación (T11, salvo lo que escribe el hook), remitos normales y stock (T12), cuenta corriente (T16), importador de saldos iniciales (cambia la columna del tipo `opening_stockpile`).

## Glosario

| Español | Inglés |
|---|---|
| acopio | stockpile |
| artículo | article |
| cobro / aplicación de cobro | payment / payment application |
| comprobante | document |
| condición de IVA | vat_condition |
| cuenta corriente | (customer) account |
| depósito (rol) | warehouse |
| lista de precios | price list |
| mostrador (rol) | counter |
| nota de crédito / débito | credit note / debit note |
| presupuesto | quote |
| punto de venta | point of sale |
| recibo | receipt |
| remito | delivery note |
| responsable inscripto / monotributo / consumidor final / exento | vat_registered / monotax / final_consumer / vat_exempt |
