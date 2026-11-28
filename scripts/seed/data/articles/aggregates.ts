import type { ArticleGroup } from "../types";

const category = "Áridos";
const supplier = "canteras";

export const aggregateGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Áridos a granel",
    codePrefix: "ARG",
    supplier,
    rows: [
      ["Arena fina a granel", "m3", "34000"],
      ["Arena gruesa de río a granel", "m3", "38000"],
      ["Piedra partida 6-20 a granel", "m3", "52000"],
      ["Piedra partida 10-30 a granel", "m3", "50000"],
      ["Granza 6-12 a granel", "m3", "54000"],
      ["Arena de trituración 0-6 a granel", "m3", "30000"],
      ["Cascote picado a granel", "m3", "24000"],
      ["Tosca a granel", "m3", "15000"],
      ["Tierra negra a granel", "m3", "22000"],
    ],
  },
  {
    category,
    subcategory: "Áridos en bolsón",
    codePrefix: "ARB",
    supplier,
    rows: [
      ["Arena fina en bolsón x 1 m3", "u", "39000"],
      ["Arena gruesa en bolsón x 1 m3", "u", "43000"],
      ["Piedra partida 6-20 en bolsón x 1 m3", "u", "58000"],
      ["Granza 6-12 en bolsón x 1 m3", "u", "60000"],
      ["Mixto para hormigón (arena y piedra) en bolsón x 1 m3", "u", "52000"],
      ["Cascote picado en bolsón x 1 m3", "u", "29000"],
    ],
  },
  {
    category,
    subcategory: "Áridos en bolsa",
    codePrefix: "ARS",
    supplier,
    rows: [
      ["Arena fina en bolsa x 30 kg", "bag", "1300"],
      ["Arena gruesa en bolsa x 30 kg", "bag", "1400"],
      ["Piedra partida 6-20 en bolsa x 30 kg", "bag", "1900"],
      ["Cascote picado en bolsa x 30 kg", "bag", "1100"],
      ["Arcilla expandida Leca x 50 L", "bag", "11500"],
    ],
  },
];
