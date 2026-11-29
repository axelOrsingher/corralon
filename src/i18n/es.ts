import type { DomainErrorCode } from "@/domain/errors";

/**
 * Every user-visible string of the app, in Spanish (Argentina).
 * Components and services read them through `t("section.key")`.
 */
export const es = {
  app: {
    name: "Corralón",
    description: "Sistema de gestión para corralón de materiales",
  },
  auth: {
    login: {
      title: "Ingresar",
      subtitle: "Entrá con tu email y contraseña.",
      email: "Email",
      password: "Contraseña",
      submit: "Ingresar",
      submitting: "Ingresando…",
      invalidInput: "Completá el email y la contraseña.",
      invalidCredentials: "El email o la contraseña no son correctos.",
      demoTitle: "Usuarios de la demo",
      demoPassword: "Contraseña para todos: {password}",
    },
    logout: "Salir",
    loading: "Cargando…",
  },
  nav: {
    label: "Navegación principal",
    open: "Abrir menú",
    close: "Cerrar menú",
    items: {
      newDocument: "Nuevo comprobante",
      documents: "Comprobantes",
      customers: "Clientes",
      currentAccount: "Cuenta corriente",
      stockpiles: "Acopios",
      deliveries: "Entregas",
      stock: "Stock",
      articles: "Artículos y precios",
      import: "Importar",
      suppliers: "Proveedores",
      reports: "Reportes",
      settings: "Configuración",
    },
  },
  notFound: {
    title: "No encontramos esa página",
    description: "Puede que la dirección esté mal escrita o que la página ya no exista.",
    back: "Volver al inicio",
  },
  roles: {
    counter: {
      title: "Mostrador",
      description: "Presupuestos, facturas, remitos y cobros.",
    },
    warehouse: {
      title: "Depósito",
      description: "Preparación y entrega de mercadería.",
    },
    admin: {
      title: "Administración",
      description: "Precios, cuentas corrientes, acopios y reportes.",
    },
  },
  common: {
    underConstruction: "Esta sección todavía está en construcción.",
  },
  customers: {
    title: "Clientes",
    new: "Nuevo cliente",
    edit: "Editar cliente",
    editAction: "Editar",
    back: "Volver a clientes",
    saved: "Cliente guardado.",
    search: {
      label: "Buscar clientes",
      placeholder: "Buscar por nombre, CUIT / DNI o teléfono",
      submit: "Buscar",
      clear: "Limpiar",
      status: "Estado",
    },
    status: {
      active: "Activos",
      inactive: "Inactivos",
      all: "Todos",
    },
    columns: {
      legalName: "Nombre / razón social",
      vatCondition: "Condición de IVA",
      document: "Documento",
      phone: "Teléfono",
      priceList: "Lista de precios",
      balance: "Saldo cta. cte.",
    },
    empty: "No hay clientes que coincidan con la búsqueda.",
    count: "{count} clientes",
    countOne: "1 cliente",
    pagination: {
      label: "Paginación",
      page: "Página {page} de {pages}",
      previous: "Anterior",
      next: "Siguiente",
    },
    inactive: "Inactivo",
    generic: "Genérico",
    noDocument: "Sin documento",
    noValue: "—",
    defaultPriceList: "Por defecto",
    vatConditions: {
      vat_registered: "Responsable inscripto",
      monotax: "Monotributo",
      final_consumer: "Consumidor final",
      vat_exempt: "Exento",
    },
    docTypes: {
      cuit: "CUIT / CUIL",
      dni: "DNI",
    },
    /** Short label shown next to the number. */
    docShort: {
      cuit: "CUIT",
      dni: "DNI",
    },
    form: {
      legalName: "Nombre o razón social",
      vatCondition: "Condición de IVA",
      docType: "Tipo de documento",
      docNumber: "Número de documento",
      docNumberHint:
        "CUIT de 11 dígitos, con o sin guiones. Obligatorio salvo para consumidor final.",
      address: "Domicilio",
      phone: "Teléfono",
      email: "Email",
      priceList: "Lista de precios",
      active: "Cliente activo",
      activeHint: "Un cliente inactivo no aparece al armar un comprobante.",
      genericNotice:
        "Este es el cliente genérico para ventas sin identificar: no se puede desactivar ni cambiarle el nombre, el documento o la condición de IVA.",
      save: "Guardar",
      saving: "Guardando…",
      cancel: "Cancelar",
      invalidInput: "Revisá los datos del formulario.",
    },
    detail: {
      data: "Datos",
      account: "Cuenta corriente",
      balance: "Saldo",
      owes: "El cliente debe",
      inFavor: "Saldo a favor del cliente",
      settled: "Sin deuda",
      viewAccount: "Ver cuenta corriente",
      stockpile: "Acopios",
      stockpilePending: "Acá se va a ver lo que le debemos entregar a este cliente.",
      viewStockpile: "Ver acopios",
    },
  },
  suppliers: {
    title: "Proveedores",
    new: "Nuevo proveedor",
    edit: "Editar proveedor",
    editAction: "Editar",
    saved: "Proveedor guardado.",
    search: {
      label: "Buscar proveedores",
      placeholder: "Buscar por nombre o CUIT",
      submit: "Buscar",
      clear: "Limpiar",
    },
    columns: {
      legalName: "Razón social",
      taxId: "CUIT",
      phone: "Teléfono",
      email: "Email",
      articles: "Artículos",
    },
    empty: "No hay proveedores que coincidan con la búsqueda.",
    count: "{count} proveedores",
    countOne: "1 proveedor",
    noValue: "—",
    form: {
      legalName: "Razón social",
      taxId: "CUIT",
      taxIdHint: "11 dígitos, con o sin guiones. Se puede dejar vacío.",
      phone: "Teléfono",
      email: "Email",
      save: "Guardar",
      saving: "Guardando…",
      cancel: "Cancelar",
      invalidInput: "Revisá los datos del formulario.",
    },
  },
  articles: {
    title: "Artículos y precios",
    new: "Nuevo artículo",
    edit: "Editar artículo",
    editAction: "Editar",
    back: "Volver a artículos",
    saved: "Artículo guardado.",
    inactive: "Inactivo",
    noValue: "—",
    vatNote: "Costos y precios sin IVA. Debajo de cada precio, en gris, el precio final con IVA.",
    vatNoteShort: "Importes sin IVA.",
    search: {
      label: "Buscar artículos",
      placeholder: "Buscar por código, descripción o código de proveedor",
      category: "Rubro",
      allCategories: "Todos los rubros",
      supplier: "Proveedor",
      allSuppliers: "Todos los proveedores",
      includeInactive: "Incluir inactivos",
      submit: "Buscar",
      clear: "Limpiar",
    },
    columns: {
      code: "Código",
      description: "Descripción",
      unit: "Unidad",
      supplier: "Proveedor",
      cost: "Costo",
      stock: "Stock",
    },
    empty: "No hay artículos que coincidan con la búsqueda.",
    count: "{count} artículos",
    countOne: "1 artículo",
    pagination: {
      label: "Paginación",
      previous: "Anterior",
      next: "Siguiente",
      page: "Página {page} de {pages}",
    },
    detail: {
      data: "Datos",
      stock: "Stock actual",
    },
    form: {
      code: "Código",
      codeHint: "Único. Se guarda en mayúsculas.",
      description: "Descripción",
      unit: "Unidad",
      category: "Rubro",
      noCategory: "Sin rubro",
      supplier: "Proveedor",
      noSupplier: "Sin proveedor",
      supplierCode: "Código del proveedor",
      supplierCodeHint: "El código con el que el proveedor lista este artículo.",
      vatRate: "IVA",
      cost: "Costo sin IVA",
      costHintNew: "Las listas por margen se calculan solas a partir del costo.",
      costHintEdit:
        "Si cambiás el costo se recalculan las listas por margen y el cambio queda en el historial.",
      active: "Activo (se puede vender)",
      save: "Guardar",
      saving: "Guardando…",
      cancel: "Cancelar",
      invalidInput: "Revisá los datos del formulario.",
      invalidCost: "El costo no es un número válido.",
    },
  },
  prices: {
    title: "Precios",
    cost: "Costo",
    list: "Lista",
    withoutVat: "Sin IVA",
    withVat: "Con IVA",
    /** Short suffix next to a final price in a table cell. */
    withVatShort: "c/IVA",
    noPrice: "Sin precio",
    marginList: "Margen {margin}",
    fixedList: "Precio fijo",
    fixed: {
      label: "Precio sin IVA de {list}",
      save: "Guardar precio",
      saving: "Guardando…",
      saved: "Precio guardado.",
      unchanged: "El precio ya era ese.",
      invalid: "El precio no es un número válido.",
    },
    history: {
      title: "Historial de costo y precios",
      empty: "Este artículo todavía no tiene cambios registrados.",
      limited: "Se muestran los últimos {count} cambios.",
      date: "Fecha",
      concept: "Qué cambió",
      from: "De",
      to: "A",
      change: "Variación",
      user: "Usuario",
      source: "Origen",
      sources: {
        manual: "Manual",
        import: "Importación",
        bulk: "Aumento masivo",
      },
    },
    bulk: {
      title: "Aumento masivo",
      action: "Aumento masivo",
      description:
        "Aplicá un porcentaje a muchos artículos de una vez. Primero ves cómo quedan y después confirmás.",
      percentage: "Porcentaje",
      percentageHint: "Positivo para aumentar, negativo para bajar. Hasta 2 decimales. Ej.: 7,5",
      target: "Aplicar a",
      targetCost: "Costo (las listas por margen se recalculan)",
      targetList: "Precios de la lista {list}",
      supplier: "Proveedor",
      allSuppliers: "Todos los proveedores",
      category: "Rubro",
      allCategories: "Todos los rubros",
      categoryHint: "Un rubro incluye todos sus subrubros.",
      preview: "Ver cómo queda",
      previewing: "Calculando…",
      invalidInput: "Revisá los datos del formulario.",
      invalidPercentage: "El porcentaje no es un número válido.",
      previewTitle: "Vista previa: {percentage}",
      noFilters: "Sin filtro de proveedor ni de rubro: el cambio alcanza a todos los artículos.",
      noArticles: "Ningún artículo coincide con esos filtros.",
      nothingToChange: "Con ese porcentaje no cambia ningún importe.",
      summary: "{changed} de {articles} artículos cambian.",
      unchanged: "{count} no cambian (el redondeo los deja igual).",
      withoutPrice: "{count} artículos no tienen precio en esa lista y quedan afuera.",
      showing: "Se muestran los primeros {shown} de {total} artículos. El cambio se aplica a todos.",
      recomputed:
        "Al confirmar, los importes se vuelven a calcular con los datos de ese momento y todo se aplica junto o no se aplica nada.",
      before: "Antes",
      after: "Después",
      confirm: "Aplicar a {count} artículos",
      confirmOne: "Aplicar a 1 artículo",
      applying: "Aplicando…",
      applied: "Listo: se actualizaron {count} artículos.",
      appliedOne: "Listo: se actualizó 1 artículo.",
      appliedNone: "No había nada para cambiar.",
      discard: "Descartar",
    },
  },
  settings: {
    title: "Configuración",
    company: {
      title: "Datos de la empresa",
      legalName: "Razón social",
      taxId: "CUIT",
      vatCondition: "Condición de IVA",
      pointOfSale: "Punto de venta ARCA",
      readOnly: "Estos datos se cargan al instalar el sistema; por ahora no se cambian desde acá.",
    },
    monotaxLetter: {
      title: "Factura a monotributistas",
      description:
        "Qué letra lleva la factura cuando el cliente es monotributista. Desde la RG 5003/2021, un responsable inscripto le emite Factura A al monotributista (con la leyenda correspondiente). Dejamos la opción de emitir Factura B hasta confirmarlo con el contador.",
      scope:
        "El cambio vale para las facturas que se emitan de ahora en más. Las notas de crédito y de débito siguen llevando la letra de la factura que corrigen.",
      legend: "Letra de la factura",
      optionA: "Factura A",
      optionAHint: "Lo que indica la RG 5003/2021. Es la opción por defecto.",
      optionB: "Factura B",
      optionBHint: "Como se hacía antes de la RG 5003/2021. Usala solo si el contador lo indica.",
      save: "Guardar",
      saving: "Guardando…",
      saved: "Configuración guardada.",
      invalidInput: "Elegí Factura A o Factura B.",
    },
  },
  /** Import engine (src/domain/import): field labels, templates and messages. */
  import: {
    kinds: {
      articles: "Artículos",
      supplier_price_list: "Lista de precios de proveedor",
      customers: "Clientes",
      opening_account_balances: "Saldos iniciales de cuenta corriente",
      opening_stock: "Stock inicial",
      opening_stockpile: "Acopios pendientes de entrega",
    },
    status: {
      new: "Nuevo",
      changed: "Cambia",
      unchanged: "Sin cambios",
      error: "Con error",
      unmatched: "No es un artículo nuestro",
    },
    /** `label` is the column title (templates, mapping screen); `help` goes to the notes sheet. */
    fields: {
      articles: {
        code: {
          label: "Código",
          help: "Código del artículo en el corralón. Si ya existe se actualiza; si no, se crea. No se puede repetir en el archivo.",
        },
        description: {
          label: "Descripción",
          help: "Nombre del artículo como sale en los comprobantes.",
        },
        category: {
          label: "Rubro",
          help: "Rubro o subrubro. Si no existe, se crea al importar.",
        },
        unit: {
          label: "Unidad",
          help: "Unidad de venta: unidad, bolsa, m3, m2, m, kg, barra o litro (también abreviadas: u, bol, mts, kgs, lts...). Vacío en un artículo nuevo = unidad.",
        },
        supplier: {
          label: "Proveedor",
          help: "Nombre del proveedor habitual. Si no existe, se crea al importar.",
        },
        supplier_code: {
          label: "Código del proveedor",
          help: "Código con el que el proveedor identifica el artículo en su lista. Sirve para actualizar costos con la lista del proveedor.",
        },
        vat_rate: {
          label: "IVA %",
          help: "Alícuota de IVA: 21, 10,5, 27 o 0. Vacío en un artículo nuevo = 21.",
        },
        cost: {
          label: "Costo",
          help: "Costo unitario. Al importar se indica si los costos del archivo vienen con o sin IVA. Con más de 2 decimales se redondea.",
        },
      },
      supplier_price_list: {
        supplier_code: {
          label: "Código del proveedor",
          help: "Código del artículo en la lista del proveedor. Es lo primero que se usa para encontrar el artículo.",
        },
        code: {
          label: "Código interno",
          help: "Código del artículo en el corralón. Se usa cuando no hay coincidencia por código del proveedor.",
        },
        description: {
          label: "Descripción",
          help: "Solo para reconocer la fila en la vista previa. No modifica el artículo.",
        },
        cost: {
          label: "Costo",
          help: "Precio de lista del proveedor (nuestro costo). Al importar se indica si viene con o sin IVA. Con más de 2 decimales se redondea.",
        },
      },
      customers: {
        legal_name: {
          label: "Razón social",
          help: "Nombre y apellido o razón social del cliente.",
        },
        doc_type: {
          label: "Tipo de documento",
          help: "CUIT o DNI. Si se deja vacío se deduce por la cantidad de dígitos del número.",
        },
        doc_number: {
          label: "CUIT o DNI",
          help: "CUIT de 11 dígitos (con o sin guiones) o DNI. Identifica al cliente: si ya existe se actualiza. No se puede repetir en el archivo.",
        },
        vat_condition: {
          label: "Condición de IVA",
          help: "Responsable inscripto (RI), Monotributo, Consumidor final (CF) o Exento. Obligatoria si el cliente es nuevo y tiene CUIT.",
        },
        address: {
          label: "Dirección",
          help: "Domicilio del cliente.",
        },
        phone: {
          label: "Teléfono",
          help: "Teléfono o celular (se usa para enviar comprobantes por WhatsApp).",
        },
        email: {
          label: "Email",
          help: "Correo electrónico.",
        },
        price_list: {
          label: "Lista de precios",
          help: "Nombre de una lista de precios que ya exista. Vacío = lista por defecto.",
        },
      },
      opening_account_balances: {
        doc_number: {
          label: "CUIT o DNI del cliente",
          help: "Documento de un cliente ya cargado. No se puede repetir en el archivo.",
        },
        amount: {
          label: "Saldo",
          help: "Saldo de cuenta corriente del cliente. Positivo = el cliente debe; negativo = saldo a favor. Hasta 2 decimales.",
        },
      },
      opening_stock: {
        code: {
          label: "Código",
          help: "Código de un artículo ya cargado. No se puede repetir en el archivo.",
        },
        quantity: {
          label: "Cantidad",
          help: "Stock actual del artículo, en su unidad. Hasta 3 decimales.",
        },
      },
      opening_stockpile: {
        doc_number: {
          label: "CUIT o DNI del cliente",
          help: "Documento de un cliente ya cargado.",
        },
        code: {
          label: "Código",
          help: "Código de un artículo ya cargado. Cada par cliente-artículo va una sola vez.",
        },
        quantity: {
          label: "Cantidad pendiente",
          help: "Cantidad que el cliente ya pagó y todavía no retiró. Hasta 3 decimales.",
        },
      },
    },
    /** One message per `ImportErrorCode` (src/domain/import/types.ts). */
    errors: {
      unsupported_file_type: "Ese tipo de archivo no se puede importar. Usá un Excel (.xlsx) o un CSV.",
      legacy_xls_file:
        "Los Excel viejos (.xls) no se pueden leer. Abrilo en Excel y guardalo como .xlsx.",
      file_too_large: "El archivo es demasiado grande (máximo {maxMb} MB).",
      unreadable_file: "No se pudo leer el archivo. Puede estar dañado o protegido con contraseña.",
      empty_file: "El archivo está vacío.",
      too_many_rows:
        "La hoja \"{sheet}\" tiene más de {max} filas. Dividila en varios archivos.",
      too_many_columns:
        "La fila de títulos de la hoja \"{sheet}\" llega hasta la columna {count} y el máximo es {max}. Borrá las columnas que sobran a la derecha.",
      invalid_mapping:
        "Falta indicar la columna de algún dato obligatorio, o dos datos apuntan a la misma columna.",
    },
    /** One message per `ImportRowErrorCode`. */
    rowErrors: {
      required: "Falta un dato obligatorio.",
      cell_error:
        "La celda tiene un error de Excel ({value}). Corregí la fórmula en el archivo o escribí el valor a mano.",
      code_looks_like_scientific_notation:
        "\"{value}\" está en notación científica: Excel mostró el número abreviado y se perdieron dígitos. En Excel, dale a la columna formato Texto (o Número sin decimales), volvé a escribir los códigos y exportá de nuevo.",
      invalid_number: "\"{value}\" no es un número válido.",
      ambiguous_decimal_separator:
        "No se puede saber si \"{value}\" usa coma o punto decimal. Indicá el separador decimal de la columna.",
      negative_not_allowed: "No puede ser negativo.",
      too_many_decimals: "Admite hasta {max} decimales.",
      number_out_of_range: "El número es demasiado grande.",
      unsupported_vat_rate: "\"{value}\" no es una alícuota de IVA válida (21, 10,5, 27 o 0).",
      invalid_unit: "No se reconoce la unidad \"{value}\".",
      invalid_vat_condition: "No se reconoce la condición de IVA \"{value}\".",
      invalid_doc_type: "No se reconoce el tipo de documento \"{value}\" (CUIT o DNI).",
      invalid_doc_number: "\"{value}\" no es un CUIT ni un DNI.",
      invalid_cuit: "El CUIT \"{value}\" no es válido.",
      invalid_dni: "El DNI \"{value}\" no es válido.",
      invalid_email: "El email \"{value}\" no es válido.",
      missing_article_key: "La fila no tiene código del proveedor ni código interno.",
      duplicate_in_file: "Está repetido en el archivo: ya aparece en la fila {row}.",
      article_not_found: "No existe un artículo con el código \"{value}\".",
      ambiguous_article:
        "Hay más de un artículo con ese código ({codes}); no se sabe cuál es. Corregí los códigos repetidos antes de importar.",
      customer_not_found: "No existe un cliente con ese documento.",
      ambiguous_customer: "Hay más de un cliente cargado con ese dato; no se sabe cuál es.",
      price_list_not_found: "No existe la lista de precios \"{value}\".",
      vat_condition_required: "Un cliente nuevo con CUIT necesita la condición de IVA.",
      cuit_required: "Esa condición de IVA necesita un CUIT.",
      ambiguous_supplier:
        "Hay más de un proveedor que se llama «{value}» ({names}); no se sabe cuál es. Unificalos o cambiale el nombre a uno antes de importar.",
      ambiguous_category:
        "Hay más de un rubro que se llama «{value}» ({names}); no se sabe cuál es. Unificalos o cambiale el nombre a uno antes de importar.",
      ambiguous_price_list:
        "Hay más de una lista de precios que se llama «{value}» ({names}); no se sabe cuál es. Cambiale el nombre a una antes de importar.",
      has_operations:
        "Este saldo ya tiene operaciones en el sistema (comprobantes, cobros, entregas o ajustes). El archivo lo reemplazaría y esas operaciones dejarían de verse en el saldo, así que no se importa. Si de verdad querés reemplazarlo, marcá «Reemplazar el saldo aunque ya tenga operaciones».",
      text_too_long: "Admite hasta {max} caracteres.",
      generic_customer_protected:
        "Es el cliente genérico «Consumidor Final»: no se le puede cambiar el nombre ni la condición de IVA.",
    },
    /** One message per `ImportRowWarningCode`. */
    rowWarnings: {
      cost_rounded: "El costo {from} se redondea a {to}.",
      article_of_other_supplier:
        "Se encontró por nuestro código el artículo {code}, que es del proveedor {supplier}, no del elegido. Se le actualiza el costo igual: revisá que sea el mismo artículo.",
      possible_duplicate_customer:
        "Ya hay un cliente \"{name}\" cargado sin documento; puede ser el mismo. No se unen: revisalo después de importar.",
      similar_name_exists:
        "Se va a crear «{name}», pero ya existe uno muy parecido ({existing}). Si es el mismo, corregí el nombre en el archivo para no duplicarlo.",
      replaces_operations:
        "Este saldo ya tiene operaciones en el sistema: se reemplaza igual, con un ajuste por la diferencia.",
    },
    templates: {
      dataSheet: "Datos",
      notesSheet: "Ayuda",
      intro:
        "Completá la hoja \"Datos\" con una fila por registro. No hace falta respetar el orden ni los nombres de las columnas: al importar se elige qué columna es cada dato.",
      notesColumns: {
        column: "Columna",
        required: "Obligatoria",
        help: "Qué va",
      },
      required: {
        yes: "Sí",
        no: "No",
        oneOf: "Al menos uno de los dos códigos",
      },
      numbersNote:
        "Números: en Excel van como número, sin el signo $. En un CSV, con coma decimal (1250,50).",
      examplesNote: "Las filas de ejemplo de la hoja \"Datos\" se pueden borrar.",
      fileNames: {
        articles: "plantilla-articulos",
        supplier_price_list: "plantilla-lista-proveedor",
        customers: "plantilla-clientes",
        opening_account_balances: "plantilla-saldos-cuenta-corriente",
        opening_stock: "plantilla-stock-inicial",
        opening_stockpile: "plantilla-acopios-pendientes",
      },
    },
    /** Example rows of the templates, by field key. Numbers with decimal comma. */
    examples: {
      articles: {
        row1: {
          code: "CEM001",
          description: "Cemento Portland x 50 kg",
          category: "Cementos",
          unit: "bolsa",
          supplier: "Materiales del Centro SA",
          supplier_code: "MC-1001",
          vat_rate: "21",
          cost: "9850,50",
        },
        row2: {
          code: "ARE001",
          description: "Arena fina",
          category: "Áridos",
          unit: "m3",
          supplier: "Canteras Serranas SRL",
          supplier_code: "CS-0200",
          vat_rate: "21",
          cost: "32400",
        },
        row3: {
          code: "HIE008",
          description: "Hierro aletado 8 mm x 12 m",
          category: "Hierros",
          unit: "barra",
          supplier: "",
          supplier_code: "",
          vat_rate: "21",
          cost: "8725,75",
        },
      },
      supplier_price_list: {
        row1: {
          supplier_code: "MC-1001",
          code: "CEM001",
          description: "Cemento Portland x 50 kg",
          cost: "10342,50",
        },
        row2: {
          supplier_code: "MC-1002",
          code: "",
          description: "Cal hidratada x 25 kg",
          cost: "5980",
        },
        row3: {
          supplier_code: "",
          code: "ARE001",
          description: "Arena fina x m3",
          cost: "34020,25",
        },
      },
      customers: {
        row1: {
          legal_name: "Construcciones del Sur SRL",
          doc_type: "CUIT",
          doc_number: "30-71234567-1",
          vat_condition: "Responsable inscripto",
          address: "Av. Colón 1250, Tandil",
          phone: "249 4123456",
          email: "compras@example.com",
          price_list: "",
        },
        row2: {
          legal_name: "Pérez, Juan Carlos",
          doc_type: "CUIT",
          doc_number: "20-28456123-7",
          vat_condition: "Monotributo",
          address: "Pinto 845, Tandil",
          phone: "249 4654321",
          email: "",
          price_list: "",
        },
        row3: {
          legal_name: "Gómez, María",
          doc_type: "DNI",
          doc_number: "31222333",
          vat_condition: "Consumidor final",
          address: "",
          phone: "",
          email: "",
          price_list: "",
        },
      },
      opening_account_balances: {
        row1: { doc_number: "30-71234567-1", amount: "1250300,50" },
        row2: { doc_number: "20-28456123-7", amount: "-45000" },
      },
      opening_stock: {
        row1: { code: "CEM001", quantity: "320" },
        row2: { code: "ARE001", quantity: "18,5" },
      },
      opening_stockpile: {
        row1: { doc_number: "30-71234567-1", code: "CEM001", quantity: "200" },
        row2: { doc_number: "30-71234567-1", code: "ARE001", quantity: "12,5" },
      },
    },
  },
  /** Admin importer screen (/admin/importar, T09). */
  importer: {
    title: "Importar",
    description:
      "Cargá artículos, listas de precios de proveedores, clientes y saldos iniciales desde un Excel o un CSV. Primero ves qué va a cambiar y después confirmás.",
    invalidInput: "No se pudieron leer los datos del formulario. Volvé a intentarlo.",
    noFile: "Elegí un archivo.",
    templateNotFound: "Esa plantilla no existe.",
    /** Joins the last item of a list: "Código y Descripción". */
    and: " y ",
    steps: {
      label: "Pasos de la importación",
      kind: "Qué importar",
      file: "Archivo",
      mapping: "Columnas",
      preview: "Vista previa",
      result: "Listo",
    },
    kinds: {
      title: "¿Qué querés importar?",
      choose: "Elegir",
      templates: "Plantilla:",
      xlsx: "Excel",
      csv: "CSV",
      descriptions: {
        articles:
          "Alta y modificación de artículos: código, descripción, rubro, unidad, proveedor, IVA y costo. Los rubros y proveedores que no existan se crean.",
        supplier_price_list:
          "Actualiza el costo de los artículos de un proveedor con su lista. Las listas por margen se recalculan y todo queda en el historial de precios.",
        customers:
          "Alta y modificación de clientes: CUIT o DNI, condición de IVA, contacto y lista de precios.",
        opening_account_balances:
          "Saldo de cuenta corriente de cada cliente al empezar a usar el sistema.",
        opening_stock: "Stock de cada artículo al empezar a usar el sistema.",
        opening_stockpile: "Lo que cada cliente ya pagó y todavía no retiró, por artículo.",
      },
      openingNote:
        "Es para la carga inicial, antes de empezar a operar con el sistema. El archivo dice el saldo FINAL de cada uno y reemplaza al que hay ahora: se carga la diferencia como movimiento de apertura, así que importar dos veces el mismo archivo no duplica nada. Un saldo que ya tiene operaciones (comprobantes, cobros, entregas, ajustes) no se reemplaza, salvo que lo pidas en la vista previa.",
    },
    file: {
      title: "Elegí el archivo",
      label: "Archivo Excel (.xlsx) o CSV, hasta {maxMb} MB",
      reading: "Leyendo el archivo…",
      tooLarge: "El archivo pesa más de {maxMb} MB.",
      selected: "{name} · {format} · {rows} filas de datos · títulos en la fila {row}",
      sheet: "Hoja",
      sheetOption: "{name} ({count} filas)",
      hiddenSheetOption: "{name} ({count} filas, oculta)",
      headerRow: "Fila de títulos",
      headerRowHint: "La detectamos sola; cambiala si los títulos están en otra fila.",
      delimiter: "Separador del CSV",
      delimiters: {
        semicolon: "Punto y coma (;)",
        comma: "Coma (,)",
        tab: "Tabulación",
      },
      reread: "Volver a leer",
      headers: "Títulos encontrados: {headers}",
      continue: "Continuar",
      back: "Volver",
    },
    mapping: {
      title: "¿Qué columna es cada dato?",
      hint: "Propusimos una columna para cada dato según los títulos del archivo. Revisala y corregila si hace falta.",
      field: "Dato",
      column: "Columna del archivo",
      samples: "Ejemplos",
      required: "Obligatorio",
      oneOf: "Al menos uno de los códigos",
      unassigned: "— Sin asignar —",
      columnOption: "{letter}: {header}",
      untitled: "(sin título)",
      missingRequired: "Falta elegir la columna de: {fields}.",
      missingOneOf: "Elegí la columna de al menos uno de estos datos: {fields}.",
      sameColumn: "{fields} apuntan a la misma columna.",
      supplier: "Proveedor de la lista",
      chooseSupplier: "— Elegí el proveedor —",
      vatQuestion: "¿Los costos del archivo incluyen IVA?",
      vatYes: "Sí, incluyen IVA (se descuenta según la alícuota de cada artículo)",
      vatNo: "No, son sin IVA",
      vatSuggested: "Lo deducimos del título «{header}». Revisalo.",
      vatUnknown: "El título de la columna no lo dice: elegí una opción.",
      decimalQuestion: "¿Qué separador decimal usa la columna «{header}»?",
      decimalSamples: "Ejemplos del archivo: {samples}",
      decimalComma: "Coma: 1.250,50",
      decimalDot: "Punto: 1,250.50",
      fileColumns: "Columnas del archivo",
      preview: "Ver vista previa",
      previewing: "Calculando…",
    },
    preview: {
      title: "Vista previa",
      total: "Filas leídas",
      skipped: "Se saltearon {count} filas vacías o títulos de sección.",
      average: "Variación promedio del costo: {pct}",
      newCategories: "Rubros que se van a crear: {names}",
      newSuppliers: "Proveedores que se van a crear: {names}",
      similar: {
        title: "Revisá antes de confirmar: estos nombres nuevos se parecen a otros que ya existen",
        category: "Rubro nuevo «{name}»: ya existe uno muy parecido ({existing}).",
        supplier: "Proveedor nuevo «{name}»: ya existe uno muy parecido ({existing}).",
        hint: "Si son el mismo, corregí el nombre en el archivo y volvé a cargarlo; si no, se crean como nuevos.",
      },
      operations: {
        replace: "Reemplazar el saldo aunque ya tenga operaciones",
        warningOne:
          "1 fila es de un saldo que ya tiene operaciones en el sistema (comprobantes, cobros, entregas o ajustes). Por defecto no se importa.",
        warning:
          "{count} filas son de saldos que ya tienen operaciones en el sistema (comprobantes, cobros, entregas o ajustes). Por defecto no se importan.",
        replaceWarning:
          "Si marcás la opción, esos saldos quedan iguales a los del archivo con un ajuste por la diferencia: lo que pasó después de la carga inicial deja de verse en el saldo. Usala solo si el archivo está al día.",
      },
      columns: {
        row: "Fila",
        record: "Registro",
        change: "Antes → después",
        variation: "Variación",
        messages: "Observaciones",
      },
      empty: "No hay filas en este grupo.",
      limited: "Se muestran las primeras {shown} de {total} filas de este grupo.",
      page: "Página {page} de {pages}",
      previous: "Anterior",
      next: "Siguiente",
      noValue: "—",
      missing: {
        title: "Artículos del proveedor que no vienen en el archivo ({count})",
        hint: "No se les hace nada. Puede que estén discontinuados o que el proveedor les haya cambiado el código.",
        limited: "Se muestran los primeros {shown}.",
      },
      errorsSkipped: "Las {count} filas con error no se importan.",
      errorsSkippedOne: "La fila con error no se importa.",
      abortOnErrors: "Si hay filas con error, no importar nada",
      nothingToChange: "El archivo coincide con lo que ya está cargado: no hay nada para cambiar.",
      recomputed:
        "Al confirmar se vuelve a leer el archivo y a comparar con los datos de ese momento; todo se aplica junto o no se aplica nada.",
      confirm: "Confirmar importación",
      confirmNothing: "Registrar la importación sin cambios",
      confirming: "Importando…",
      backToMapping: "Volver a las columnas",
      recompute: "Volver a calcular la vista previa",
    },
    result: {
      title: "Importación terminada",
      applied: "Filas aplicadas: {count}",
      unchanged: "Sin cambios: {count}",
      skipped: "Filas con error que no se importaron: {count}",
      unmatched: "Filas que no son artículos nuestros (ignoradas): {count}",
      historyRows: "Cambios de costo y precio en el historial: {count}",
      movements: "Movimientos de apertura: {count}",
      nothing: "No había nada para cambiar; la importación quedó registrada en el historial.",
      links: {
        articles: "Ver artículos",
        supplier: "Ver artículos del proveedor",
        customers: "Ver clientes",
        stockpiles: "Ver acopios",
      },
      another: "Importar otro archivo",
    },
    history: {
      title: "Importaciones anteriores",
      empty: "Todavía no hay importaciones.",
      columns: {
        date: "Fecha",
        user: "Usuario",
        kind: "Qué se importó",
        file: "Archivo",
        result: "Resultado",
      },
      counts: "{total} filas: {new} nuevas, {changed} cambian, {unchanged} sin cambios, {error} con error",
      unmatched: ", {unmatched} no encontradas",
      noDetail: "{total} filas",
      noValue: "—",
    },
    units: {
      u: "Unidad",
      bag: "Bolsa",
      m3: "m³",
      m2: "m²",
      m: "Metro",
      kg: "Kilogramo",
      bar: "Barra",
      l: "Litro",
    },
  },
  /** Electronic invoicing (src/server/arca, T13). */
  arca: {
    /** Why ARCA could not authorize now; the document stays pending CAE. */
    unavailableReasons: {
      timeout: "ARCA no respondió a tiempo.",
      network: "No hay conexión con ARCA.",
      response_interrupted:
        "Se cortó la conexión mientras ARCA respondía. Puede haber autorizado el comprobante: se consulta antes de reintentar.",
      http_error: "El servicio de ARCA respondió con un error.",
      wsaa_already_authenticated:
        "ARCA tiene un ticket de acceso vigente que este sistema perdió. Se puede volver a pedir cuando venza (hasta 12 horas).",
      wsaa_fault:
        "ARCA rechazó el certificado o la autenticación. Revisá el certificado y la configuración.",
      wsfe_fault: "El servicio de facturación de ARCA rechazó el pedido o la autenticación.",
      service_error: "ARCA tiene un problema interno. Probá de nuevo en unos minutos.",
      invalid_response: "ARCA respondió algo que no se pudo interpretar.",
      mock_failure: "Falla simulada de ARCA (modo demo).",
    },
    pendingCae:
      "La factura quedó pendiente de CAE: se va a reintentar. No se entrega al cliente hasta que tenga CAE.",
    rejected: "ARCA rechazó el comprobante.",
    /** Messages of the mock authorizer (demo); they imitate ARCA's. */
    mockErrors: {
      number_out_of_sequence:
        "El número del comprobante no se corresponde con el próximo a autorizar ({expected}).",
      issue_date_before_last:
        "La fecha del comprobante ({date}) es anterior a la del último comprobante autorizado ({last}).",
      issue_date_out_of_range:
        "La fecha del comprobante ({date}) no puede estar a más de {days} días de hoy ({today}).",
      total_mismatch:
        "El importe total no es la suma del neto, lo no gravado, lo exento, el IVA y los tributos.",
      net_mismatch: "El importe neto no coincide con la suma de las bases imponibles de IVA.",
      vat_total_mismatch: "El IVA total no coincide con la suma del IVA por alícuota.",
      vat_line_mismatch: "El IVA de una alícuota no coincide con la base imponible por la alícuota.",
      class_a_requires_cuit: "Un comprobante A requiere que el receptor se identifique con CUIT.",
      receptor_condition_invalid:
        "La condición frente al IVA del receptor no es válida para la clase de comprobante.",
      associated_voucher_required:
        "Una nota de crédito o de débito requiere informar el comprobante asociado.",
      associated_voucher_invalid:
        "El comprobante asociado no es válido (letra, tipo o fecha posterior al comprobante).",
      invoice_with_associated_voucher: "Una factura no lleva comprobante asociado.",
      invalid_doc_number: "El número de documento del receptor no es válido.",
      injected: "Rechazo simulado de ARCA (modo demo).",
    },
  },
  /** One message per `DomainErrorCode` (src/domain/errors.ts). */
  domainErrors: {
    invalid_number: "\"{value}\" no es un número válido.",
    invalid_quantity: "La cantidad tiene que ser mayor a cero y tener hasta 3 decimales.",
    invalid_unit_price: "El precio unitario no puede ser negativo y admite hasta 2 decimales.",
    invalid_discount: "La bonificación tiene que estar entre 0 y 100 %, con hasta 2 decimales.",
    /** `{rate}` arrives already formatted for es-AR (comma decimal): "10,55". */
    unsupported_vat_rate: "La alícuota de IVA {rate} % no está soportada.",
    document_without_items: "El comprobante tiene que tener al menos un ítem.",
    issuer_not_vat_registered:
      "Solo se pueden emitir comprobantes fiscales si la empresa es responsable inscripto.",
    invalid_origin_letter:
      "Una nota de crédito o de débito lleva la letra de la factura A o B a la que corresponde.",
    invalid_status_transition: "Ese cambio de estado no está permitido para este comprobante.",
    authorized_document_requires_credit_note:
      "Un comprobante autorizado no se puede modificar, anular ni borrar: hay que emitir una nota de crédito.",
    document_not_editable: "Solo se pueden modificar o borrar comprobantes en borrador.",
    invalid_cuit: "El CUIT no es válido.",
    invalid_dni: "El DNI no es válido.",
    legal_name_required: "Completá el nombre o la razón social.",
    invalid_email: "El email no es válido.",
    cuit_required:
      "Un responsable inscripto, monotributista o exento tiene que tener un CUIT válido.",
    doc_type_required: "Elegí el tipo de documento (CUIT o DNI).",
    duplicate_doc_number: "Ya existe un cliente con ese documento: {name}.",
    customer_not_found: "No encontramos ese cliente.",
    generic_customer_protected:
      "El cliente genérico «Consumidor Final» no se puede desactivar ni cambiar de nombre, documento o condición de IVA.",
    generic_customer_name_reserved:
      "Ya existe el cliente genérico «Consumidor Final». Usá ese o cargá el nombre o el documento de la persona.",
    price_list_not_found: "La lista de precios elegida no existe.",
    supplier_not_found: "No encontramos ese proveedor.",
    duplicate_supplier_tax_id: "Ya existe un proveedor con ese CUIT: {name}.",
    invalid_amount: "El importe no puede ser negativo y admite hasta 2 decimales.",
    invalid_percentage:
      "El porcentaje tiene que ser distinto de cero, mayor a -100 %, de hasta 1.000 % y con hasta 2 decimales.",
    bulk_preview_stale:
      "Los costos o precios cambiaron desde la vista previa (o el aumento ya se aplicó). Volvé a calcular la vista previa antes de confirmar.",
    article_not_found: "No encontramos ese artículo.",
    article_code_required: "Completá el código del artículo.",
    article_code_too_long: "El código del artículo admite hasta {max} caracteres.",
    article_description_required: "Completá la descripción del artículo.",
    article_description_too_long: "La descripción del artículo admite hasta {max} caracteres.",
    article_code_taken: "Ya existe un artículo con el código {code}.",
    unit_not_found: "La unidad elegida no existe.",
    category_not_found: "El rubro elegido no existe.",
    price_list_not_fixed:
      "El precio de una lista por margen se calcula solo a partir del costo; no se puede cargar a mano.",
    company_not_configured: "Todavía no están cargados los datos de la empresa.",
    import_preview_stale:
      "Los datos cambiaron desde la vista previa (o esta importación ya se aplicó). Volvé a calcular la vista previa antes de confirmar.",
    import_has_errors:
      "El archivo tiene {count} filas con error y elegiste no importar nada si hay errores. Corregí el archivo o desmarcá esa opción.",
    import_vat_question_required: "Indicá si los costos del archivo incluyen IVA.",
    import_decimal_separator_required:
      "Indicá el separador decimal de la columna «{field}».",
    import_supplier_required: "Elegí el proveedor de la lista.",
    document_not_found: "No encontramos ese comprobante.",
    customer_inactive: "El cliente «{name}» está inactivo. Reactivalo o elegí otro.",
    article_inactive: "El artículo {code} está inactivo.",
    article_without_price:
      "El artículo {code} no tiene precio en la lista {list}. Cargale un precio o escribí el precio a mano.",
    invalid_date:
      "La fecha no es válida. Un presupuesto o remito puede tener fecha de hasta 30 días antes o después de hoy; una factura o nota de crédito lleva la fecha de hoy.",
    invalid_conversion: "Este comprobante no se puede pasar a ese tipo de comprobante.",
    conversion_item_not_found: "Ese ítem no pertenece al comprobante de origen.",
    /** `{remaining}` arrives already formatted for es-AR. */
    conversion_quantity_exceeded:
      "Del artículo {code} queda {remaining} para pasar a este comprobante.",
    nothing_left_to_convert: "No queda nada de este comprobante para pasar a ese tipo.",
    document_type_not_available:
      "Los pedidos y las notas de débito todavía no están disponibles.",
    derived_document_customer_locked:
      "Un comprobante hecho a partir de otro mantiene el cliente del original. Para otro cliente, armá un comprobante nuevo.",
    derived_document_item_locked:
      "En un comprobante hecho a partir de otro solo se pueden cambiar cantidades o quitar renglones: no se agregan artículos y precio, bonificación, alícuota y descripción quedan como en el original.",
    document_notes_too_long: "Las observaciones admiten hasta {max} caracteres.",
    invalid_date_filter: "La fecha del filtro no es válida (tiene que ser un día existente).",
    fiscal_customer_cuit_required:
      "Un comprobante A necesita un cliente con CUIT válido. Cargale el CUIT al cliente.",
    fiscal_associated_voucher_required:
      "La nota de crédito o de débito tiene que indicar el comprobante que corrige.",
    fiscal_associated_voucher_mismatch:
      "El comprobante asociado no corresponde: tiene que ser de la misma letra y de otro tipo.",
  } satisfies Record<DomainErrorCode, string>,
} as const;

type Leaves<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${Leaves<T[K]>}`;
}[keyof T & string];

export type TranslationKey = Leaves<typeof es>;

/**
 * Returns the text for a dotted key. `{name}` placeholders are replaced with `params`.
 */
export function t(
  key: TranslationKey,
  params: Record<string, string | number> = {},
): string {
  let node: unknown = es;
  for (const part of key.split(".")) {
    node =
      typeof node === "object" && node !== null
        ? (node as Record<string, unknown>)[part]
        : undefined;
  }
  if (typeof node !== "string") {
    throw new Error(`Missing translation: ${key}`);
  }
  return interpolate(node, params);
}

/** Replaces `{name}` placeholders; unknown placeholders are left as they are. */
export function interpolate(
  text: string,
  params: Record<string, string | number>,
): string {
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}
