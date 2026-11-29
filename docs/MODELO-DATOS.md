# Modelo de datos (borrador)

Regla de oro: los saldos (stock, cuenta corriente, acopio pendiente) **se calculan sumando movimientos**. Nada se pisa.

Los nombres de tablas, columnas y valores de enums van en inglés (ver `CLAUDE.md`). Al final hay un glosario español → inglés.

```
company                  id, legal_name, tax_id (CUIT), vat_condition, arca_point_of_sale, cert_ref,
                         monotax_invoice_letter (A|B, default A)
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
                         notes (observaciones, null si vacío)
document_items           id, document_id, article_id, description, quantity, unit_id,
                         unit_price, discount_pct, vat_rate, subtotal,
                         origin_item_id (ítem del documento de origen del que se copió)
document_sequences       type, letter, point_of_sale (PK compuesta), last_number

stock_movements          id, article_id, quantity (+/-), document_id,
                         reason (delivery_note|purchase|adjustment|return|opening), created_at
account_movements        id, customer_id, amount (+ debe / - haber), document_id, created_at
stockpile_movements      id, customer_id, article_id, quantity (+ al facturar acopio / - al entregar),
                         document_id, created_at

payments                 id, receipt_id (documents.id), method (cash|transfer|check|card), amount, reference
payment_applications     id, receipt_id (documents.id), document_id, amount
audit_log                id, user_id, entity, entity_id, action, data (jsonb), created_at
```

Implementado en `src/server/db/schema/` (Drizzle); las migraciones de `src/server/db/migrations/` se generan con `pnpm db:generate`, más bloques de SQL a mano al final de `0000_init.sql` (triggers de solo-inserción de los movimientos) y de `0002_documents_item_origin_notes_guards.sql` (triggers de comprobantes), que Drizzle no modela. Todas las tablas tienen además `created_at`. Los enums de Postgres se arman con las tuplas de `src/domain/types.ts`: los literales se definen en un solo lugar.

Views (reales en Postgres, tipadas en Drizzle con `pgView`):
- `current_stock (article_id, quantity)` = suma(`stock_movements`) por artículo. Una fila por artículo; `0.000` si no tiene movimientos.
- `account_balances (customer_id, balance)` = suma(`account_movements`) por cliente. Una fila por cliente; `0.00` si no tiene movimientos. Positivo = el cliente debe.
- `pending_stockpile (customer_id, article_id, quantity)` = suma(`stockpile_movements`) por cliente y artículo. Solo pares con algún movimiento: sin movimientos no hay fila; entregado por completo queda en `0.000`.

Las tablas de movimientos (`stock_movements`, `account_movements`, `stockpile_movements`) son **solo-inserción y la base lo impone**: un trigger `BEFORE UPDATE OR DELETE` en cada una (`<tabla>_append_only`) levanta una excepción (`DECISIONES.md` 27). Un error se corrige con un movimiento compensatorio. Un movimiento nunca es cero. `document_id` null = movimiento sin comprobante (saldo inicial, ajuste).

`document_sequences` es el contador de la numeración interna (presupuestos, remitos, recibos; `DECISIONES.md` 11 y 23). Es el único número que se pisa: un contador no es un saldo. Se incrementa con `INSERT ... ON CONFLICT DO UPDATE SET last_number = last_number + 1 RETURNING` dentro de la transacción del comprobante, que bloquea la fila hasta el commit. Facturas y notas de crédito no lo usan: las numera el autorizador.

`documents`: único por `(type, letter, point_of_sale, number)` cuando `number` no es null (borradores y facturas `pending_cae` no tienen número). `customer_id` es obligatorio (`DECISIONES.md` 25). Cuánto de un comprobante ya se facturó, acreditó o entregó tampoco se guarda: cada ítem copiado apunta a su ítem de origen (`document_items.origin_item_id`, índice `document_items_origin_item_id_idx`) y lo convertido se suma sobre los ítems que descienden de cada renglón, en toda la cadena; lo que queda es el mínimo sobre el renglón y sus ancestros (`ConversionChain`, `getConversionStatus`, `DECISIONES.md` 49).

**Solo los borradores cambian y la base lo impone** (`DECISIONES.md` 57): el trigger `document_items_draft_only` rechaza `UPDATE`/`DELETE` de ítems de un comprobante que no está en `draft`; `documents_guard` rechaza borrar un comprobante que no es borrador, volverlo a `draft`, salir de `authorized`/`voided` y, fuera de borrador, cambiar tipo, letra, punto de venta, cliente, usuario, importes, origen, acopio u observaciones; número y fecha solo cambian mientras está `pending_cae`, y el CAE no cambia una vez `authorized`.

Restricciones CHECK (`DECISIONES.md` 32):
- `documents`: si `status = authorized` tiene `cae` y `number`; `letter` es A o B para `invoice` / `credit_note` / `debit_note` y X para los demás tipos.
- `document_items`: `quantity > 0`, `unit_price >= 0`, `discount_pct` entre 0 y 100.
- `payments.amount > 0`, `payment_applications.amount > 0`, `document_sequences.last_number >= 0`.
- `stock_movements.quantity`, `account_movements.amount`, `stockpile_movements.quantity` distintos de 0.
- `categories.parent_id <> id`.

`users.email` es único sin distinguir mayúsculas (índice único sobre `lower(email)`).

`prices`: una fila por (artículo, lista, `valid_from`); el vigente es el de `valid_from` más reciente que no esté en el futuro (`valid_from <= now()`); una fila con fecha futura es un precio programado (`DECISIONES.md` 26).

Tipos: importes `numeric(14,2)`, cantidades `numeric(14,3)`, porcentajes `numeric(6,2)`. Precios y costos se guardan **sin IVA**. En TypeScript los `numeric` son `string`.

## Acopio: unidades vs. pesos (a confirmar con el cliente)

La Vuelta 1 modela el acopio **en unidades**: al facturar un acopio se suma la cantidad por artículo en `stockpile_movements`; cada remito de entrega la resta. El cliente tiene congelado "200 bolsas de cemento", no un importe.

Si el cliente confirma que el acopio es un **saldo en pesos**, cambia así:

- `stockpile_movements` deja de tener `article_id` y `quantity` y pasa a llevar `amount` (+ al facturar el acopio, − al entregar).
- Cada remito de entrega se **valoriza al precio del día** de la lista del cliente y descuenta ese importe del saldo.
- `pending_stockpile` pasa a ser un saldo por cliente (no por artículo); la pantalla "qué le debemos" muestra pesos en lugar de cantidades.
- La factura de acopio deja de necesitar ítems por artículo (puede ser un único concepto "anticipo de materiales").
- Hay que definir qué pasa si el saldo no alcanza para la entrega (diferencia a cuenta corriente) y si el saldo se ajusta por inflación.

El cambio está acotado a esa tabla, su view, el servicio de acopios y dos pantallas. El resto (facturación, remitos, stock) no cambia.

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
