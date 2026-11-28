import type { ArticleGroup } from "../types";

const category = "Aislaciones e impermeabilizantes";
const supplier = "pinturas";

export const waterproofingGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Membranas",
    codePrefix: "MEM",
    supplier,
    rows: [
      ["Membrana asfáltica con aluminio 4 mm 40 kg x 10 m2", "u", "44000"],
      ["Membrana asfáltica con aluminio 35 kg x 10 m2", "u", "39500"],
      ["Membrana asfáltica geotextil 4 mm x 10 m2", "u", "62000"],
      ["Membrana autoadhesiva con aluminio 10 cm x 10 m", "u", "9500"],
      ["Membrana líquida fibrada x 20 kg", "u", "58000"],
      ["Membrana líquida poliuretánica x 20 kg", "u", "78000"],
      ["Pintura asfáltica x 18 L", "u", "36000"],
    ],
  },
  {
    category,
    subcategory: "Hidrófugos y selladores",
    codePrefix: "HID",
    supplier,
    rows: [
      ["Hidrófugo Ceresita x 20 kg", "u", "23500"],
      ["Hidrófugo Ceresita x 10 kg", "u", "12500"],
      ["Hidrófugo Ceresita x 1 kg", "u", "1900"],
      ["Sellador poliuretánico Sikaflex 1A x 300 ml", "u", "9800"],
      ["Silicona neutra transparente x 280 ml", "u", "4900"],
      ["Espuma de poliuretano x 750 ml", "u", "9200"],
    ],
  },
  {
    category,
    subcategory: "Aislantes",
    codePrefix: "AIS",
    supplier,
    rows: [
      ["Lana de vidrio con aluminio 50 mm 1,20 x 18 m", "u", "74000"],
      ["Lana de vidrio sin revestir 50 mm 1,20 x 18 m", "u", "52000"],
      ["Aislante espuma aluminizada 10 mm x 20 m2", "u", "39000"],
      ["Plancha de telgopor 20 mm 1 x 1 m", "u", "1600"],
      ["Plancha de telgopor 30 mm 1 x 1 m", "u", "2400"],
      ["Plancha de telgopor 50 mm 1 x 1 m", "u", "4000"],
      ["Film de polietileno negro 200 micrones ancho 4 m", "m", "1500"],
      ["Barrera de agua y viento 1,50 x 30 m", "u", "82000"],
    ],
  },
];
