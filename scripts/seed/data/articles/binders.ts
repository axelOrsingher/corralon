import type { ArticleGroup } from "../types";

const category = "Aglomerantes";
const supplier = "materiales";

export const binderGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Cementos",
    codePrefix: "CEM",
    supplier,
    rows: [
      ["Cemento Portland CPC40 Loma Negra x 50 kg", "bag", "8300"],
      ["Cemento Portland CPC40 Avellaneda x 50 kg", "bag", "8150"],
      ["Cemento Portland CPF40 Holcim x 50 kg", "bag", "8200"],
      ["Cemento Portland CPC40 Loma Negra x 25 kg", "bag", "4500"],
      ["Cemento de albañilería Plasticor x 40 kg", "bag", "6300"],
      ["Cemento de albañilería Hidralit x 40 kg", "bag", "6100"],
      ["Cemento blanco Pingüino x 25 kg", "bag", "16200"],
      ["Cemento blanco x 1 kg", "u", "1100"],
    ],
  },
  {
    category,
    subcategory: "Cales",
    codePrefix: "CAL",
    supplier,
    rows: [
      ["Cal hidráulica Cacique Plus x 25 kg", "bag", "4100"],
      ["Cal hidratada El Milagro x 25 kg", "bag", "4300"],
      ["Cal aérea hidratada Hidrat x 30 kg", "bag", "4600"],
    ],
  },
  {
    category,
    subcategory: "Yesos",
    codePrefix: "YES",
    supplier,
    rows: [
      ["Yeso París Tuyango x 40 kg", "bag", "9800"],
      ["Yeso proyectable Knauf MP75 x 30 kg", "bag", "9600"],
      ["Yeso París x 1 kg", "u", "700"],
    ],
  },
  {
    category,
    subcategory: "Adhesivos y pastinas",
    codePrefix: "ADH",
    supplier,
    rows: [
      ["Adhesivo cerámico Klaukol impermeable x 30 kg", "bag", "8800"],
      ["Adhesivo Klaukol porcelanato x 30 kg", "bag", "14500"],
      ["Adhesivo Klaukol flex x 30 kg", "bag", "19500"],
      ["Adhesivo cerámico Weber Col clásico x 30 kg", "bag", "7900"],
      ["Adhesivo Weber Col porcelanato x 30 kg", "bag", "13800"],
      ["Adhesivo Perfecto piso sobre piso x 30 kg", "bag", "15500"],
      ["Adhesivo para bloques HCCA x 30 kg", "bag", "7600"],
      ["Pastina Klaukol gris x 5 kg", "u", "6200"],
      ["Pastina Klaukol blanca x 5 kg", "u", "7000"],
      ["Pastina Klaukol talco x 1 kg", "u", "1900"],
      ["Pastina Klaukol negra x 1 kg", "u", "2100"],
    ],
  },
  {
    category,
    subcategory: "Morteros y revoques",
    codePrefix: "MOR",
    supplier,
    rows: [
      ["Revoque fino a la cal interior Weber x 25 kg", "bag", "5600"],
      ["Revoque fino a la cal exterior Weber x 25 kg", "bag", "6100"],
      ["Revoque 3 en 1 Weber Promex x 30 kg", "bag", "7400"],
      ["Mortero para mampostería x 40 kg", "bag", "5200"],
      ["Hormigón seco premezclado H21 x 30 kg", "bag", "4900"],
      ["Carpeta autonivelante x 25 kg", "bag", "17500"],
    ],
  },
];
