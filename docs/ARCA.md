# Facturación electrónica con ARCA

Código en `src/server/arca/`. Decisiones relacionadas: `DECISIONES.md` 11, 18, 19, 29, 30, 51–56 y 58–60.

Desde 2024 AFIP se llama ARCA, pero los web services siguen en los hosts históricos (`afip.gov.ar`) y el QR sigue apuntando a `afip.gob.ar`.

## Qué hay

| Pieza | Archivo | Estado |
|---|---|---|
| Contrato `InvoiceAuthorizer` (independiente de la base) | `types.ts` | Hecho |
| Armado del pedido a partir del comprobante (`buildAuthorizationRequest`) | `request.ts` | Hecho, con tests |
| Mapeo de códigos (tipo de comprobante, documento, condición IVA receptor, alícuotas) | `codes.ts` | Hecho |
| URL del QR (`buildArcaQrUrl`) | `qr.ts` | Hecho; reproduce byte a byte el ejemplo oficial |
| ¿El comprobante que tiene ARCA es el nuestro? (`isSameVoucher`) | `match.ts` | Hecho, con tests |
| Autorizador **mock** (demo y tests) | `mock.ts` | Hecho; es el que se usa por defecto |
| Cliente WSAA (login con certificado, firma CMS, cache del ticket) | `wsaa.ts` | Hecho, **probado solo con respuestas simuladas** |
| Cliente WSFEv1 (`FECompUltimoAutorizado`, `FECAESolicitar`, `FECompConsultar`, `FEDummy`) | `wsfe.ts`, `soap.ts` | Hecho; `FEDummy` probado contra homologación real, el resto con respuestas simuladas |
| Autorizador **real** | `real.ts` | Hecho, **apagado** (`ARCA_MODE=mock`) |
| Lectura de certificado y clave (solo servidor) | `credentials.ts` | Hecho |
| Selección por `ARCA_MODE` (`getInvoiceAuthorizer`) | `index.ts` | Hecho |
| Prueba desde la terminal contra homologación | `smoke.ts` | Hecho |

`index.ts` y `credentials.ts` importan `server-only`: si un componente de cliente los importa, el build de Next falla. El certificado y la clave se leen de archivos del servidor y nunca salen del proceso.

## Cómo responde el autorizador

`authorize(pedido)` nunca tira excepción por algo que haga ARCA; devuelve uno de tres resultados:

- **`authorized`**: CAE, vencimiento del CAE, número y observaciones (ARCA puede aprobar con observaciones).
- **`rejected`**: rechazo explícito de ARCA **a ese pedido**, con sus códigos y mensajes. En un **primer intento** el número no se usó y el comprobante se puede anular (`pending_cae → voided`, decisión 30). En un **reenvío** después de un `unavailable` no prueba nada sobre el intento anterior (un 10016 "número fuera de secuencia" es justo lo que recibe el reenvío de un número que ARCA ya autorizó): ver la regla (c) más abajo.
- **`unavailable`**: ARCA no respondió o respondió algo en lo que no se puede confiar (timeout, sin red, conexión cortada mientras llegaba la respuesta, HTTP 5xx, WSAA caído o rechazando el certificado, error interno de WSFE 500–502, respuesta ilegible, aprobación de un número distinto del pedido). El comprobante **queda `pending_cae`**. ARCA pudo haberlo autorizado igual: ver la regla (b).

Solo tira excepción ante errores de programación (número no entero, fecha mal formada, importes que no son decimales). `getLastAuthorizedNumber` y `queryVoucher` tiran `ArcaUnavailableError` si ARCA no responde y `ArcaRequestError` si responde con errores (por ejemplo, punto de venta no habilitado). `queryVoucher` devuelve `null` si ARCA no tiene ese comprobante (error 602); **una excepción no es "no existe"**.

Motivos de transporte: `timeout` y `network` pasan **antes** de recibir respuesta (ARCA puede o no haber recibido el pedido: un corte justo después de mandarlo se ve igual que "nunca salió"); `response_interrupted` pasa **después** de recibir los encabezados de la respuesta (ARCA sí recibió el pedido y estaba contestando: lo más probable es que haya autorizado). Los tres son `unavailable` y en los tres hay que consultar; la diferencia sirve para logs y para el admin.

El cliente real **no reintenta solo** un `FECAESolicitar` después de un timeout (podría autorizar dos veces). Sí lo repite una vez cuando WSFE rechaza el token (error 600), porque en ese caso el pedido no se procesó: renueva el ticket y vuelve a mandar. Si WSFE contesta SOAP faults una y otra vez (`wsfe_fault`), el comprobante queda `pending_cae` en cada intento: escalar después de N intentos (avisar al admin, dejar de reintentar) es trabajo pendiente, no está hecho (decisión 51).

## Contrato para quien llama (T11)

Está en el comentario de `InvoiceAuthorizer` (`types.ts`). El autorizador no puede hacerlo cumplir; saltearlo puede emitir dos facturas por una venta o anular una que ARCA autorizó:

- **(a) Guardar antes de mandar.** Antes de `authorize`, dejar guardado (commit en la base) el número que se intenta y el pedido tal como se manda (como mínimo fecha, total, tipo y número de documento del cliente; mejor el pedido entero), para poder reconocerlo después de una respuesta perdida o de un reinicio.
- **(b) Después de cualquier `unavailable`** (y después de un reinicio entre (a) y la respuesta), lo primero es `queryVoucher(númeroIntentado)`. Si lo encuentra y `isSameVoucher(encontrado, pedidoIntentado)` → se toma ese CAE y **no se reenvía**. Si lo encuentra pero no es el nuestro → otro tomó ese número: se renumera. Si da `null` → se reenvía.
- **(c) Un `rejected` a un reenvío no habilita a anular.** Solo se anula después de un `queryVoucher(númeroIntentado)` que respondió `null`. T11 lo aplica a todo rechazo de un número que ya se había mandado antes (por cualquier comprobante de la secuencia) y a todo 10016: nuestro → se adopta; `null` → se anula; ARCA no contesta → queda `pending_cae` y la próxima reconciliación lo vuelve a consultar.
- **(d) Nunca reintentar con `getLastAuthorizedNumber() + 1` sin hacer (b):** si el intento perdido se autorizó, eso manda una segunda factura por la misma venta (el test "a blind retry with getLast()+1..." de `mock.test.ts` lo muestra: ARCA termina con N y N+1).
- **(e) Fechas.** ARCA rechaza (10016) una fecha anterior a la del último comprobante autorizado de ese punto de venta y tipo y, para productos, una fecha a más de 5 días de hoy. **Un comprobante que sigue pendiente otro día hay que re-fecharlo al día del reintento** antes de reenviarlo (y guardar el nuevo pedido como en (a)). `isSameVoucher` se compara contra el pedido del intento que se está verificando, no contra el re-fechado.
- **(f) Serializar** `getLastAuthorizedNumber` → `authorize` por (punto de venta, tipo) entre procesos (por ejemplo un lock en la base), o dos facturas piden el mismo número.

`isSameVoucher(lookup, request)` (`match.ts`, pura) compara punto de venta, tipo, número, fecha, total (como decimal), tipo de documento y número de documento (sin ceros a la izquierda).

## Mapeos

| Nuestro | ARCA |
|---|---|
| Factura A / B | `CbteTipo` 1 / 6 |
| Nota de débito A / B | 2 / 7 |
| Nota de crédito A / B | 3 / 8 |
| Documento CUIT / DNI / sin documento | `DocTipo` 80 / 96 / 99 (con `DocNro` 0) |
| `vat_registered` | `CondicionIVAReceptorId` 1 (IVA Responsable Inscripto) |
| `vat_exempt` | 4 (IVA Sujeto Exento) |
| `final_consumer` | 5 (Consumidor Final) |
| `monotax` | 6 (Responsable Monotributo) |
| IVA 0 % / 10,5 % / 21 % / 27 % | `AlicIva.Id` 3 / 4 / 5 / 6 |
| Concepto | Siempre 1 (productos). Servicios (2, 3) piden fechas de servicio y no están soportados. |
| Moneda | Siempre `PES`, cotización 1. |

El IVA va por alícuota: `BaseImp` = neto de esa alícuota, `Importe` = round(base × alícuota) (decisión 29). `ImpNeto` = suma de las bases (incluye la base al 0 %), `ImpIVA` = suma de los importes, `ImpTotal` = neto + IVA. No gravado (`ImpTotConc`), exento (`ImpOpEx`) y otros tributos (`ImpTrib`) van en 0: el MVP no tiene percepciones. Las facturas B también informan neto e IVA discriminados a ARCA; solo el PDF muestra el precio con IVA incluido.

La "condición frente al IVA del receptor" la introdujo la RG 5616 (dictada en 2024, obligatoria desde 2025). Clases aceptadas (las que usa el mock para rechazar como ARCA): A con 1 o 6; B con 4, 5 o 6.

## Mock

`createMockAuthorizer({ store, failure, now })`. Numera como ARCA (último + 1 por punto de venta y tipo; otro número se rechaza con el código **10016**, el de ARCA), controla las fechas como ARCA (también con **10016**: fecha anterior a la del último autorizado de ese punto de venta y tipo, o a más de 5 días de hoy para productos; "hoy" es el día argentino de `now()`, que por defecto es el reloj real leído en cada llamada) y rechaza lo que ARCA rechazaría: total que no suma, neto distinto de la suma de bases, IVA por alícuota que no coincide con base × alícuota (tolerancia de 1 centavo), comprobante A sin CUIT, condición de IVA del receptor que no corresponde a la clase, nota sin comprobante asociado o con uno de otra letra o posterior. Esos rechazos usan códigos propios del mock (`9000x`), no los de ARCA.

CAE falso pero reproducible: `7` + 13 dígitos de un SHA-256 del pedido (mismo pedido, mismo CAE). Vence a los 10 días de la fecha del comprobante.

**El lado de ARCA, persistente:** el mock guarda en un `MockAuthorizerStore` lo que sabe ARCA, **no** lo que sabemos nosotros: por (punto de venta, tipo) el último número y la fecha del último autorizado, y los comprobantes autorizados (clave, número, CAE, vencimiento, fecha, total, neto, IVA, tipo y número de documento). Así `getLastAuthorizedNumber` y `queryVoucher` contestan como ARCA también después de una respuesta perdida y de un reinicio. **No sirve derivarlo de nuestros comprobantes** (`max(number)` de `documents`): lo que ARCA autorizó es justo lo que pudimos no haber registrado, y el mock terminaría de acuerdo con nuestros errores.

```ts
interface MockAuthorizerStore {
  getSequence(key): Promise<{ lastNumber: number; lastIssueDate: string | null }>;
  getVoucher(key & { number }): Promise<VoucherLookup | null>;
  // Corre `work` con la secuencia bloqueada; `save` guarda el comprobante y avanza número y fecha
  // en la misma transacción (solo lastNumber + 1, una vez).
  reserve<T>(key, work: ({ sequence, save }) => Promise<T>): Promise<T>;
}
```

`createInMemoryMockStore()` es la implementación en memoria (tests, demo descartable; se pierde al reiniciar). `createDbMockStore(db)` (`src/server/services/arca-mock-store.ts`, T11) es la respaldada en la base **en sus propias tablas** (`arca_mock_sequences`, `arca_mock_vouchers`, migración 0003, sin relación con `documents`): `reserve` = una transacción que crea la fila de la secuencia si falta, la bloquea (`SELECT ... FOR UPDATE`), corre `work` y hace commit del comprobante junto con el nuevo último número y fecha; si `work` tira, rollback. Es la que usa la app (`getAppInvoiceAuthorizer`).

**Fallas simuladas** (`ARCA_MOCK_FAIL` o la opción `failure`):

| Valor | Efecto |
|---|---|
| `unavailable` | Todo falla como si ARCA estuviera caído: `authorize` da `unavailable`, las consultas tiran `ArcaUnavailableError`. |
| `rejected` | Todo `authorize` se rechaza (código 99999). |
| `flaky:<n>` | Los primeros n `authorize` dan `unavailable` sin autorizar. |
| `lost_response:<n>` | Los primeros n `authorize` **autorizan** (usan el número) pero responden `unavailable`, como si se perdiera la respuesta; sirve para probar la regla "consultar antes de reintentar". |

## Ticket de acceso (WSAA)

Para cada llamada a WSFE hace falta un ticket (token + sign) que da WSAA y dura unas 12 horas. Se obtiene firmando un pedido (TRA) con el certificado: CMS/PKCS#7 SignedData, SHA-256, contenido incluido (no "detached"), certificado del firmante adentro; es lo mismo que `openssl cms -sign -nodetach -outform der`.

- Se guarda en memoria y, si está `ARCA_TA_CACHE_PATH`, en un archivo JSON. Se renueva 10 minutos antes de vencer.
- El archivo se escribe con un temporal de nombre aleatorio creado en exclusiva y después se renombra (escritura atómica); queda con permisos **600** (y si ya existía con permisos más abiertos, se le ajustan al leerlo); la carpeta, si la crea la app, queda **700** (una carpeta existente no se toca). **En Windows esos permisos no hacen nada**: el archivo guarda token y sign **en texto plano** y lo puede leer cualquiera con acceso a la carpeta. En Windows conviene no configurar `ARCA_TA_CACHE_PATH` o ponerlo en una carpeta protegida con ACL solo para el usuario del servicio. Con el token y sign alguien puede facturar en nombre de la empresa hasta que venza el ticket (12 h).
- **WSAA no entrega un ticket nuevo mientras el anterior siga vigente** (falla `coe.alreadyAuthenticated`). Si la app se reinicia sin el archivo de cache, no puede facturar hasta que venza el ticket anterior (hasta 12 h); en ese caso responde `unavailable` con motivo `wsaa_already_authenticated`. Por eso **en producción hay que configurar `ARCA_TA_CACHE_PATH`** en un disco persistente.
- Un solo login a la vez: los pedidos simultáneos esperan el mismo.
- Si WSFE rechaza el token (600), se descarta **ese** token (memoria y archivo) y se pide otro. Si mientras tanto otro pedido ya consiguió un ticket nuevo, no se toca: dos llamadas que fallaron con el mismo ticket viejo terminan en un solo login. Descartar el nuevo dejaría a la app sin ticket y con WSAA respondiendo `coe.alreadyAuthenticated` hasta que venza. (Si ARCA rechaza con 600 un ticket que para WSAA sigue vigente, el nuevo login igual va a dar `coe.alreadyAuthenticated`; eso depende de ARCA y no se puede evitar desde acá.)

## Endpoints

| Servicio | Homologación | Producción |
|---|---|---|
| WSAA `LoginCms` | `https://wsaahomo.afip.gov.ar/ws/services/LoginCms` | `https://wsaa.afip.gov.ar/ws/services/LoginCms` |
| WSFEv1 | `https://wswhomo.afip.gov.ar/wsfev1/service.asmx` | `https://servicios1.afip.gov.ar/wsfev1/service.asmx` |

SOAP 1.1, `Content-Type: text/xml; charset=utf-8`. WSFE: espacio de nombres `http://ar.gov.afip.dif.FEV1/`, `SOAPAction` = espacio de nombres + operación. WSAA: espacio de nombres `http://wsaa.view.sua.dvadac.desein.afip.gov`, `SOAPAction` vacío.

## Lo que NO se pudo verificar sin certificado

Todo lo de abajo está escrito a partir de los manuales publicados (WSAA, WSFEv1, RG 5616, especificación del QR) y testeado contra respuestas XML **escritas a mano con esa forma**, no grabadas de ARCA. Hay que confirmarlo en la primera prueba en homologación:

1. **Que WSAA acepte la firma CMS que genera `node-forge`** (con atributos firmados `contentType`, `messageDigest` y `signingTime`). El test verifica que el CMS es válido y que la firma RSA-SHA256 verifica con el certificado, pero solo WSAA dice si lo acepta.
2. **El formato exacto de las respuestas reales** de `loginCms` (el XML del ticket va escapado dentro de `loginCmsReturn`) y de los faults (código `ns1:coe.alreadyAuthenticated` y otros, con HTTP 500).
3. **El orden de `CondicionIVAReceptorId`** dentro de `FECAEDetRequest` (lo ponemos después de `MonCotiz` y antes de `CbtesAsoc`, como en el WSDL vigente que conocemos). Los servicios .asmx validan el orden de los elementos.
4. **Los códigos de error**: 600 (token inválido o vencido), 601 (CUIT no incluida en el token), 602 (sin resultados), 500–502 (errores internos), 10016 (número fuera de secuencia). Los demás rechazos se muestran tal cual llegan.
5. **Qué condiciones de IVA del receptor acepta cada clase** (A: 1 y 6; B: 4, 5 y 6). En particular, si una factura B a monotributista se sigue aceptando (decisión 19).
6. **La tolerancia** de ARCA entre el IVA informado y base × alícuota. El mock usa 1 centavo; nuestros totales son exactos, así que no debería importar.
7. **El tope para facturar B a consumidor final sin identificar** (`DocTipo` 99). Hoy no se controla: si ARCA lo rechaza, el rechazo llega como `rejected` con su mensaje.
8. **Que la factura B al 0 %** (alícuota 3) se acepte como gravada al 0 % dentro de `ImpNeto`.

Sí se verificó contra homologación real: `FEDummy` (endpoint, `SOAPAction`, espacio de nombres y lectura de la respuesta). Responde `AppServer/DbServer/AuthServer = OK`.

## Cómo activar homologación

Todo con la clave fiscal (nivel 3) de quien vaya a facturar (en las pruebas puede ser la CUIT de un desarrollador).

1. **Generar clave privada y pedido de certificado (CSR)**, en una máquina de confianza:

   ```sh
   openssl genrsa -out arca.key 2048
   openssl req -new -key arca.key -out arca.csr \
     -subj "/C=AR/O=Razon Social/CN=corralon/serialNumber=CUIT 30712345671"
   ```

   `CN` es el alias del "computador fiscal" (sin espacios); `serialNumber` lleva `CUIT ` y la CUIT sin guiones. Si se quiere la clave cifrada, agregar `-aes256` al primer comando y usar `ARCA_KEY_PASSPHRASE`.

2. **Obtener el certificado de homologación:** en el portal de ARCA, adherir el servicio **"WSASS - Autogestión Certificados Homologación"** (Administrador de Relaciones de Clave Fiscal → Adherir servicio). Entrar a WSASS → "Nuevo certificado": nombre (= el `CN`) y pegar el contenido de `arca.csr`. Copiar el certificado que devuelve a `arca.crt` (PEM, empieza con `-----BEGIN CERTIFICATE-----`).

3. **Autorizar el servicio de facturación:** en WSASS → "Crear autorización a servicio": elegir el certificado (alias), la CUIT representada y el servicio **`wsfe`** (Facturación Electrónica).

   En **producción** los pasos 2 y 3 son otros: el certificado se pide en **"Administración de Certificados Digitales"** (agregar alias, subir el CSR, descargar el certificado) y el servicio se asocia en **"Administrador de Relaciones de Clave Fiscal"** → Nueva relación → ARCA → WebServices → Facturación Electrónica, eligiendo como representante el computador fiscal (el alias).

4. **Punto de venta:** en producción hay que dar de alta un punto de venta electrónico para web services en **"Administración de puntos de venta y domicilios"**, con el sistema **"RECE para aplicativo y web services"** (no "Factura en línea", que es para el facturador web de ARCA). Ese número va en `company.arca_point_of_sale`. En homologación, en general, se puede probar con cualquier punto de venta sin darlo de alta (a confirmar en la primera prueba).

5. **Variables de entorno** (en el servidor, nunca en el repo; ver `.env.example`):

   ```sh
   ARCA_MODE=real
   ARCA_ENV=homologation
   ARCA_CUIT=30712345671
   ARCA_CERT_PATH=/etc/corralon/arca/arca.crt
   ARCA_KEY_PATH=/etc/corralon/arca/arca.key
   # ARCA_KEY_PASSPHRASE=...      solo si la clave está cifrada
   ARCA_TA_CACHE_PATH=/var/lib/corralon/arca-ta.json
   # ARCA_TIMEOUT_MS=20000
   ```

   Con `ARCA_MODE=real` la app valida todo al crear el autorizador (CUIT con dígito verificador, archivos legibles, que el certificado corresponda a la clave y no esté vencido) y falla con un mensaje claro.

6. **Primera prueba** desde la terminal (solo corre contra homologación):

   ```sh
   pnpm exec tsx --conditions=react-server src/server/arca/smoke.ts 1
   pnpm exec tsx --conditions=react-server src/server/arca/smoke.ts 1 --authorize
   ```

   El primero llama a `FEDummy`, hace el login en WSAA y pregunta el último número de factura B del punto de venta 1. El segundo además pide un CAE para una factura B de $ 121 a consumidor final y la vuelve a consultar. Si el login falla, el mensaje de WSAA dice por qué (certificado no confiable, sin relación con el servicio, hora del servidor desfasada, etc.). `--conditions=react-server` hace que `server-only` no corte la ejecución fuera de Next.

7. **Producción:** además de `ARCA_ENV=production` hace falta `ARCA_ALLOW_PRODUCTION=true`. Se controla en `getArcaEnv`, en `createInvoiceAuthorizer` y en el constructor de `RealInvoiceAuthorizer` (leyendo la variable del proceso, no del objeto de configuración), así que un `ArcaEnv` armado a mano tampoco llega a producción. En producción cada comprobante es real y no se puede borrar.

## Para el servicio de facturación (T11)

```ts
// Servicios (src/server/services), tests y seed: archivos sueltos, sin server-only.
import type { InvoiceAuthorizer, AuthorizationResult } from "@/server/arca/types";
import { buildAuthorizationRequest } from "@/server/arca/request";
import { arcaVoucherType } from "@/server/arca/codes";
import { isSameVoucher } from "@/server/arca/match";
import { createMockAuthorizer, type MockAuthorizerStore, type MockReservation } from "@/server/arca/mock";
import { buildArcaQrUrl } from "@/server/arca/qr"; // T15

// Server actions / páginas: el punto de entrada, que importa server-only.
import { getInvoiceAuthorizer } from "@/server/arca";
```

- Los servicios reciben el `InvoiceAuthorizer` como parámetro (así los tests y el seed le pasan un mock) y **no importan `@/server/arca`** (su `index.ts` importa `server-only`, que fuera de Next tira error; un test que lo necesite hace `vi.mock("server-only", () => ({}))`). Las server actions usan `getInvoiceAuthorizer({ mockStore })`, que crea uno solo por proceso (las opciones cuentan solo en la primera llamada).
- Flujo de un primer intento (con el lock de (f)): `getLastAuthorizedNumber` → `buildAuthorizationRequest({ ..., number: last + 1, issueDate: hoy })` → **guardar número y pedido (a)** → `authorize`.
- Reintento de un `pending_cae`: `queryVoucher(númeroIntentado)` → encontrado y `isSameVoucher` → tomar CAE; `null` → re-fechar a hoy si cambió el día (e), guardar el nuevo pedido y reenviar (con el mismo número si sigue siendo último + 1; si no, renumerar). `rejected` en un primer intento → se puede anular; en un reenvío, solo después de un `queryVoucher` que dio `null` (c). Los textos para el usuario están en `es.arca` (`unavailableReasons`, `pendingCae`, `rejected`).
- Mock persistente para la demo: `getInvoiceAuthorizer({ mockStore })` con un `MockAuthorizerStore` respaldado en su propia tabla (ver "Mock").
- **Implementado (T11)** en `src/server/services/documents/` (`fiscal.ts` tiene el contrato; `invoices.ts`, `credit-notes.ts`): lease por secuencia para (f), intento con el pedido entero commiteado antes de `authorize` (a), reconciliación de todos los intentos desconocidos de la secuencia con `queryVoucher` + `isSameVoucher` antes de pedir un número (b, d), anulación por rechazo solo después de esa verificación (c), re-fechado al día del envío (e). Detalle en `DECISIONES.md` 58–60. Las server actions pasan `getAppInvoiceAuthorizer()` de `src/server/invoice-authorizer.ts`.
- **Endurecimiento (revisión de T11):**
  - El lease dura `max(300 s, 2 × maxCallMs + 60 s)`: `InvoiceAuthorizer.maxCallMs` es el peor caso de una llamada (el cliente real declara `4 × ARCA_TIMEOUT_MS`: dos rondas de login WSAA + WSFE). Se renueva antes de cada llamada externa y se verifica (dueño y no vencido) dentro de la transacción que guarda el intento, justo antes de `authorize`; sin lease no se manda nada.
  - Si al llegar la respuesta el intento ya lo verificó otro (que tomó un lease vencido), no se aplica a ciegas: un `authorized` se confirma con `queryVoucher` + `isSameVoucher` y se adopta; un `unavailable` sobre un intento marcado `absent` deja una fila de re-chequeo para volver a consultar.
  - Si `getLastAuthorizedNumber` ya cubre un número que esa misma pasada encontró `absent` para uno de nuestros comprobantes (el pedido perdido llegó entre la consulta y esa llamada), se consulta de nuevo antes de tomar último + 1.
  - Las NC/ND mandan la condición de IVA y el documento del receptor del pedido AUTORIZADO de la factura, no de la ficha actual del cliente.
  - **Ventana que queda contra ARCA real:** un pedido que hizo timeout y ARCA procesa DESPUÉS de las dos consultas (reconciliación y re-chequeo) y de que ya se mandó otro número para el mismo comprobante deja dos comprobantes para una venta. Requiere que ARCA procese un pedido minutos después del timeout del cliente; sin idempotencia del lado de ARCA no se puede cerrar del todo. Probar en homologación cuánto tarda ARCA en descartar un pedido cortado.
