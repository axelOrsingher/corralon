import type { ArticleGroup } from "../types";

const category = "Maderas";
const supplier = "materiales";

export const timberGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Tirantes y listones",
    codePrefix: "MAT",
    supplier,
    rows: [
      ["Tirante pino cepillado 2x4\" x 3,05 m", "u", "7800"],
      ["Tirante pino cepillado 2x6\" x 3,05 m", "u", "11700"],
      ["Tirante pino cepillado 2x6\" x 4,27 m", "u", "16400"],
      ["Tirante pino cepillado 3x6\" x 4,27 m", "u", "24600"],
      ["Tirante pino cepillado 2x8\" x 4,88 m", "u", "25000"],
      ["Tirante saligna 3x6\" x 4,50 m", "u", "29000"],
      ["Listón pino 1x2\" x 3,05 m", "u", "1500"],
      ["Listón pino 2x2\" x 3,05 m", "u", "2900"],
    ],
  },
  {
    category,
    subcategory: "Tablas y machimbres",
    codePrefix: "MAB",
    supplier,
    rows: [
      ["Tabla pino para encofrado 1x4\" x 3,05 m", "u", "2500"],
      ["Tabla pino para encofrado 1x6\" x 3,05 m", "u", "3800"],
      ["Machimbre pino 1/2\" x 4\"", "m2", "7800"],
      ["Machimbre pino 3/4\" x 5\"", "m2", "11500"],
      ["Puntal de eucalipto 2,50 a 3 m", "u", "3900"],
    ],
  },
  {
    category,
    subcategory: "Tableros",
    codePrefix: "MAF",
    supplier,
    rows: [
      ["Fenólico 18 mm 1,22 x 2,44 m", "u", "42000"],
      ["Fenólico con film para encofrado 18 mm 1,22 x 2,44 m", "u", "52000"],
      ["OSB 9 mm 1,22 x 2,44 m", "u", "13500"],
      ["OSB 11 mm 1,22 x 2,44 m", "u", "16500"],
      ["OSB 18 mm 1,22 x 2,44 m", "u", "27000"],
    ],
  },
];
