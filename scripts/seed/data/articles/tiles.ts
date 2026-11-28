import type { ArticleGroup } from "../types";

const category = "Pisos y revestimientos";
const supplier = "pinturas";

// Tiles are priced and sold by m2 (the box size is part of the description).
export const tileGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Cerámicos",
    codePrefix: "CER",
    supplier,
    rows: [
      ["Cerámico piso 36x36 gris cemento 1ra (caja 2,33 m2)", "m2", "8000"],
      ["Cerámico piso 36x36 antideslizante exterior (caja 2,33 m2)", "m2", "8900"],
      ["Cerámico piso 45x45 símil madera 1ra (caja 2,03 m2)", "m2", "9800"],
      ["Cerámico piso 56x56 símil mármol 1ra (caja 2,20 m2)", "m2", "11500"],
      ["Cerámico piso 20x20 rojo patio (caja 1,60 m2)", "m2", "7400"],
      ["Cerámico piso 33x33 económico 2da (caja 2,00 m2)", "m2", "5900"],
    ],
  },
  {
    category,
    subcategory: "Porcelanatos",
    codePrefix: "POR",
    supplier,
    rows: [
      ["Porcelanato 60x60 pulido beige (caja 1,44 m2)", "m2", "19500"],
      ["Porcelanato 60x60 símil cemento gris rectificado (caja 1,44 m2)", "m2", "17500"],
      ["Porcelanato 58x58 esmaltado mate (caja 1,68 m2)", "m2", "15800"],
      ["Porcelanato 20x120 símil madera (caja 1,44 m2)", "m2", "23500"],
      ["Porcelanato 80x80 pulido blanco (caja 1,28 m2)", "m2", "28000"],
      ["Porcelanato 60x120 símil mármol (caja 1,44 m2)", "m2", "31000"],
    ],
  },
  {
    category,
    subcategory: "Revestimientos y terminaciones",
    codePrefix: "REV",
    supplier,
    rows: [
      ["Revestimiento 30x60 blanco brillante (caja 1,62 m2)", "m2", "9500"],
      ["Revestimiento 30x60 blanco mate rectificado (caja 1,62 m2)", "m2", "11200"],
      ["Revestimiento 25x35 blanco (caja 2,00 m2)", "m2", "7900"],
      ["Revestimiento 7,5x15 subway blanco (caja 1,00 m2)", "m2", "16500"],
      ["Revestimiento 31x53 símil piedra (caja 1,80 m2)", "m2", "10800"],
      ["Zócalo cerámico 8x36", "u", "650"],
      ["Perfil de terminación aluminio 10 mm x 2,5 m", "u", "4300"],
      ["Crucetas 3 mm x 100 u", "u", "900"],
    ],
  },
];
