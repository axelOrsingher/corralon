import type { ArticleGroup } from "../types";

const category = "Pinturas";
const supplier = "pinturas";

export const paintGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Látex y enduidos",
    codePrefix: "LAT",
    supplier,
    rows: [
      ["Látex interior mate Albalatex x 20 L", "u", "62000"],
      ["Látex interior mate Albalatex x 4 L", "u", "14500"],
      ["Látex exterior Loxon x 20 L", "u", "98000"],
      ["Látex exterior Loxon x 4 L", "u", "23000"],
      ["Látex obra profesional interior x 20 L", "u", "31000"],
      ["Látex cielorrasos antihongo x 10 L", "u", "29000"],
      ["Fijador sellador al agua x 20 L", "u", "39000"],
      ["Fijador sellador al agua x 4 L", "u", "9900"],
      ["Enduido plástico interior x 25 kg", "u", "36000"],
      ["Enduido plástico interior x 6 kg", "u", "9800"],
    ],
  },
  {
    category,
    subcategory: "Esmaltes y protectores",
    codePrefix: "ESM",
    supplier,
    rows: [
      ["Esmalte sintético blanco brillante x 4 L", "u", "35000"],
      ["Esmalte sintético blanco brillante x 1 L", "u", "9800"],
      ["Convertidor de óxido negro x 1 L", "u", "11500"],
      ["Protector para madera Cetol natural x 4 L", "u", "58000"],
      ["Protector para madera Cetol natural x 1 L", "u", "16500"],
      ["Aguarrás mineral suelto", "l", "2900"],
      ["Thinner estándar suelto", "l", "3400"],
    ],
  },
  {
    category,
    subcategory: "Accesorios de pintura",
    codePrefix: "PIA",
    supplier,
    rows: [
      ["Rodillo de lana 22 cm", "u", "6900"],
      ["Pincel de cerda N°20", "u", "3900"],
      ["Pinceleta N°40", "u", "5200"],
      ["Bandeja para rodillo", "u", "2100"],
      ["Espátula de acero 10 cm", "u", "3300"],
      ["Lija al agua N°150", "u", "420"],
      ["Cinta de enmascarar 24 mm x 40 m", "u", "2600"],
    ],
  },
];
