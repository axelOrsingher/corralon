import type { ArticleGroup } from "../types";

const category = "Ladrillos y bloques";
const supplier = "canteras";

export const brickGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Ladrillos huecos",
    codePrefix: "LHU",
    supplier,
    rows: [
      ["Ladrillo hueco 8x18x33 (6 tubos)", "u", "440"],
      ["Ladrillo hueco 12x18x33 (9 tubos)", "u", "520"],
      ["Ladrillo hueco 18x18x33 (12 tubos)", "u", "720"],
      ["Ladrillo hueco portante 12x19x33", "u", "690"],
      ["Ladrillo hueco portante 18x19x33", "u", "930"],
      ["Ladrillo hueco U 18x18x33 (encadenado)", "u", "980"],
      ["Pallet ladrillo hueco 12x18x33 x 144 u", "u", "72500"],
      ["Pallet ladrillo hueco 18x18x33 x 90 u", "u", "62900"],
    ],
  },
  {
    category,
    subcategory: "Ladrillos comunes",
    codePrefix: "LCO",
    supplier,
    rows: [
      ["Ladrillo común de primera", "u", "170"],
      ["Ladrillo común pallet x 1000 u", "u", "160000"],
      ["Ladrillo de vista seleccionado", "u", "290"],
      ["Ladrillo refractario 23x11,5x6", "u", "1800"],
    ],
  },
  {
    category,
    subcategory: "Bloques de hormigón",
    codePrefix: "BLO",
    supplier,
    rows: [
      ["Bloque de hormigón 10x20x40", "u", "780"],
      ["Bloque de hormigón 13x20x40", "u", "890"],
      ["Bloque de hormigón 15x20x40", "u", "990"],
      ["Bloque de hormigón 20x20x40", "u", "1250"],
      ["Bloque de hormigón U 20x20x40 (encadenado)", "u", "1450"],
      ["Adoquín de hormigón intertrabado 8 cm", "m2", "14500"],
    ],
  },
  {
    category,
    subcategory: "Bloques HCCA",
    codePrefix: "HCC",
    supplier,
    rows: [
      ["Ladrillo HCCA Retak 60x25x10", "u", "2600"],
      ["Ladrillo HCCA Retak 60x25x12,5", "u", "3250"],
      ["Ladrillo HCCA Retak 60x25x15", "u", "3900"],
      ["Ladrillo HCCA Retak 60x25x20", "u", "5200"],
    ],
  },
  {
    category,
    subcategory: "Viguetas y losas",
    codePrefix: "VIG",
    supplier,
    rows: [
      ["Vigueta pretensada x 3,00 m", "u", "14400"],
      ["Vigueta pretensada x 3,40 m", "u", "16300"],
      ["Vigueta pretensada x 4,00 m", "u", "19200"],
      ["Vigueta pretensada x 5,00 m", "u", "26000"],
      ["Ladrillo cerámico para techo 12x25x38", "u", "780"],
      ["Bovedilla de EPS 12x42x100", "u", "3900"],
    ],
  },
];
