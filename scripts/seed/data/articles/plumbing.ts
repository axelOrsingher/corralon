import type { ArticleGroup } from "../types";

const category = "Sanitarios";
const supplier = "sanitarios";

export const plumbingGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Caños de agua",
    codePrefix: "AGC",
    supplier,
    rows: [
      ["Caño PP termofusión PN20 20 mm x 4 m", "u", "4900"],
      ["Caño PP termofusión PN20 25 mm x 4 m", "u", "7400"],
      ["Caño PP termofusión PN20 32 mm x 4 m", "u", "11800"],
      ["Caño PP termofusión PN20 40 mm x 4 m", "u", "18500"],
      ["Caño polietileno negro K4 3/4\" x 100 m", "u", "52000"],
    ],
  },
  {
    category,
    subcategory: "Accesorios termofusión",
    codePrefix: "AGA",
    supplier,
    rows: [
      ["Codo 90° PP termofusión 20 mm", "u", "330"],
      ["Codo 90° PP termofusión 25 mm", "u", "480"],
      ["Codo 90° PP termofusión 32 mm", "u", "820"],
      ["Te PP termofusión 20 mm", "u", "420"],
      ["Te PP termofusión 25 mm", "u", "590"],
      ["Cupla PP termofusión 20 mm", "u", "250"],
      ["Cupla PP termofusión 25 mm", "u", "340"],
      ["Curva sobrepaso PP termofusión 20 mm", "u", "950"],
      ["Codo PP termofusión 20 mm x 1/2\" rosca hembra", "u", "2900"],
      ["Cupla PP termofusión 25 mm x 3/4\" rosca macho", "u", "3900"],
      ["Llave de paso PP termofusión 20 mm", "u", "9500"],
    ],
  },
  {
    category,
    subcategory: "Caños de desagüe",
    codePrefix: "DEC",
    supplier,
    rows: [
      ["Caño PVC desagüe 40 mm x 4 m (3,2 mm)", "u", "6400"],
      ["Caño PVC desagüe 50 mm x 4 m (3,2 mm)", "u", "7900"],
      ["Caño PVC desagüe 63 mm x 4 m (3,2 mm)", "u", "10400"],
      ["Caño PVC desagüe 110 mm x 4 m (3,2 mm)", "u", "17500"],
      ["Caño PVC pluvial 100 mm x 4 m (1,8 mm)", "u", "9800"],
    ],
  },
  {
    category,
    subcategory: "Accesorios de desagüe",
    codePrefix: "DEA",
    supplier,
    rows: [
      ["Codo PVC 90° 110 mm M-H", "u", "2100"],
      ["Codo PVC 45° 110 mm M-H", "u", "1950"],
      ["Codo PVC 90° 50 mm M-H", "u", "620"],
      ["Codo PVC 45° 50 mm M-H", "u", "560"],
      ["Ramal PVC Y 110 x 110 mm", "u", "4200"],
      ["Ramal PVC Y 110 x 63 mm", "u", "3600"],
      ["Reducción PVC 110 x 63 mm", "u", "1700"],
      ["Pileta de patio PVC 10x10 3 entradas", "u", "3300"],
      ["Boca de acceso PVC 110 mm", "u", "4700"],
      ["Sifón doble para pileta de cocina", "u", "4900"],
      ["Rejilla acero inoxidable 15x15", "u", "3200"],
      ["Adhesivo para PVC x 250 cm3", "u", "4300"],
    ],
  },
  {
    category,
    subcategory: "Tanques",
    codePrefix: "TAN",
    supplier,
    rows: [
      ["Tanque tricapa 500 L", "u", "92000"],
      ["Tanque tricapa 750 L", "u", "122000"],
      ["Tanque tricapa 1000 L", "u", "150000"],
      ["Tanque bicapa 1000 L", "u", "128000"],
      ["Biodigestor 600 L", "u", "310000"],
      ["Base para tanque 1000 L", "u", "26000"],
      ["Flotante completo 1/2\"", "u", "5200"],
    ],
  },
];
