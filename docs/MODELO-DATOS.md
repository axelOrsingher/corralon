# Modelo de datos (borrador)

Regla de oro: los saldos (stock, cuenta corriente, acopio pendiente) **se calculan sumando movimientos**. Nada se pisa.

Los nombres de tablas, columnas y valores de enums van en inglés (ver `CLAUDE.md`). Al final hay un glosario español → inglés.

```
company                  id, legal_name, tax_id (CUIT), vat_condition, arca_point_of_sale, cert_ref,
                         monotax_invoice_letter (A|B, default A)
users                    id, name, email, password_hash, role (admin|counter|warehouse), active

categories               id, name, parent_id
units                    id, code (u, bag, m3, m2, m, kg, bar, l), name
articles                 id, code, description, category_id, unit_id, supplier_id,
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
                         origin_id (documento del que sale), is_stockpile (bool)
document_items           id, document_id, article_id, description, quantity, unit_id,
                         unit_price, discount_pct, vat_rate, subtotal

stock_movements          id, article_id, quantity (+/-), document_id,
                         reason (delivery_note|purchase|adjustment|return|opening), created_at
account_movements        id, customer_id, amount (+ debe / - haber), document_id, created_at
stockpile_movements      id, customer_id, article_id, quantity (+ al facturar acopio / - al entregar),
                         document_id, created_at

payments                 id, receipt_id (documents.id), method (cash|transfer|check|card), amount, reference
payment_applications     id, receipt_id (documents.id), document_id, amount
audit_log                id, user_id, entity, entity_id, action, data (jsonb), created_at
```

Views:
- `current_stock` = suma(`stock_movements`) por artículo
- `account_balances` = suma(`account_movements`) por cliente
- `pending_stockpile` = suma(`stockpile_movements`) por cliente y artículo

Tipos: importes `numeric(14,2)`, cantidades `numeric(14,3)`, porcentajes `numeric(6,2)`. Precios y costos se guardan **sin IVA**.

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
