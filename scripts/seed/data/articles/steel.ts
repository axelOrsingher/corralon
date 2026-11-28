import type { ArticleGroup } from "../types";

const category = "Hierros y aceros";
const supplier = "aceros";

export const steelGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Hierros en barra",
    codePrefix: "HIE",
    supplier,
    rows: [
      ["Hierro aletado ADN 420 ø6 mm x 12 m", "bar", "3800"],
      ["Hierro aletado ADN 420 ø8 mm x 12 m", "bar", "6800"],
      ["Hierro aletado ADN 420 ø10 mm x 12 m", "bar", "10600"],
      ["Hierro aletado ADN 420 ø12 mm x 12 m", "bar", "15200"],
      ["Hierro aletado ADN 420 ø16 mm x 12 m", "bar", "27100"],
      ["Hierro aletado ADN 420 ø20 mm x 12 m", "bar", "42300"],
      ["Hierro aletado ADN 420 ø25 mm x 12 m", "bar", "66000"],
    ],
  },
  {
    category,
    subcategory: "Mallas",
    codePrefix: "MAL",
    supplier,
    rows: [
      ["Malla electrosoldada Q92 15x15 ø4,2 mm 2,40 x 6 m", "u", "32000"],
      ["Malla electrosoldada Q131 15x15 ø5 mm 2,40 x 6 m", "u", "45000"],
      ["Malla electrosoldada Q188 15x15 ø6 mm 2,40 x 6 m", "u", "64500"],
      ["Malla electrosoldada R92 15x25 ø4,2 mm 2,40 x 6 m", "u", "25000"],
      ["Malla electrosoldada Q92 15x15 ø4,2 mm 2 x 3 m", "u", "14000"],
      ["Metal desplegado liviano 0,75 x 2 m", "u", "4800"],
    ],
  },
  {
    category,
    subcategory: "Alambres y clavos",
    codePrefix: "ALC",
    supplier,
    rows: [
      ["Alambre negro recocido N°16", "kg", "2900"],
      ["Alambre de fardo N°17", "kg", "3000"],
      ["Alambre galvanizado N°14", "kg", "3900"],
      ["Alambre de púas x 500 m", "u", "98000"],
      ["Alambre tejido romboidal 1,50 x 10 m", "u", "68000"],
      ["Clavo punta París 2\"", "kg", "3300"],
      ["Clavo punta París 2 1/2\"", "kg", "3250"],
      ["Clavo punta París 3\"", "kg", "3200"],
      ["Clavo punta París 4\"", "kg", "3200"],
      ["Clavo espiralado para techo 3\" con arandela", "kg", "5200"],
    ],
  },
  {
    category,
    subcategory: "Armaduras",
    codePrefix: "ARM",
    supplier,
    rows: [
      ["Estribo armado 10x10 ø4,2 mm", "u", "260"],
      ["Estribo armado 15x15 ø4,2 mm", "u", "330"],
      ["Columna armada 4 ø8 estribos 15x15 x 6 m", "u", "21000"],
      ["Viga de encadenado armada 4 ø6 estribos 10x15 x 6 m", "u", "13500"],
    ],
  },
];
