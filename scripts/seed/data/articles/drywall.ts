import type { ArticleGroup } from "../types";

const category = "Construcción en seco";
const supplier = "materiales";

export const drywallGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Placas",
    codePrefix: "PLA",
    supplier,
    rows: [
      ["Placa de yeso estándar 12,5 mm 1,20 x 2,40 m", "u", "8800"],
      ["Placa de yeso estándar 9,5 mm 1,20 x 2,40 m", "u", "7900"],
      ["Placa de yeso resistente a la humedad 12,5 mm 1,20 x 2,40 m", "u", "12400"],
      ["Placa de yeso resistente al fuego 12,5 mm 1,20 x 2,40 m", "u", "13200"],
      ["Placa cementicia 6 mm 1,20 x 2,40 m", "u", "22500"],
      ["Placa cementicia 8 mm 1,20 x 2,40 m", "u", "29500"],
      ["Placa cementicia 10 mm 1,20 x 2,40 m", "u", "37500"],
    ],
  },
  {
    category,
    subcategory: "Perfiles para construcción en seco",
    codePrefix: "PLP",
    supplier,
    rows: [
      ["Solera 70 mm x 2,60 m", "u", "3700"],
      ["Montante 69 mm x 2,60 m", "u", "4300"],
      ["Solera 35 mm x 2,60 m", "u", "2600"],
      ["Montante 34 mm x 2,60 m", "u", "3000"],
      ["Perfil omega x 2,60 m", "u", "3100"],
      ["Cantonera x 2,60 m", "u", "1500"],
      ["Perfil steel frame PGC 100 x 0,9 mm x 6 m", "u", "21000"],
    ],
  },
  {
    category,
    subcategory: "Masillas y fijaciones",
    codePrefix: "PLC",
    supplier,
    rows: [
      ["Masilla lista para usar x 32 kg", "u", "19500"],
      ["Masilla lista para usar x 7 kg", "u", "6200"],
      ["Cinta de papel microperforada x 75 m", "u", "2900"],
      ["Cinta tramada autoadhesiva x 90 m", "u", "4600"],
      ["Tornillo T1 punta aguja x 100 u", "u", "1200"],
      ["Tornillo T2 punta aguja 6x1\" x 1000 u", "u", "9500"],
      ["Tarugo nylon 8 mm con tope x 100 u", "u", "2300"],
    ],
  },
];
