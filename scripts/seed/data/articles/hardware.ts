import type { ArticleGroup } from "../types";

const category = "Herramientas y ferretería";
const supplier = "sanitarios";

export const hardwareGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Herramientas",
    codePrefix: "HER",
    supplier,
    rows: [
      ["Pala ancha cabo largo", "u", "16500"],
      ["Pala de punta cabo largo", "u", "16500"],
      ["Carretilla 90 L rueda neumática", "u", "68000"],
      ["Balde de albañil plástico 10 L", "u", "2200"],
      ["Cuchara de albañil 7\"", "u", "8900"],
      ["Fratacho plástico 30 cm", "u", "4900"],
      ["Llana dentada 10 mm", "u", "7400"],
      ["Nivel de aluminio 60 cm", "u", "11500"],
      ["Plomada 500 g", "u", "6200"],
      ["Cinta métrica 5 m", "u", "5900"],
      ["Hilo de albañil x 100 m", "u", "1800"],
      ["Maza 1 kg", "u", "9500"],
      ["Martillo carpintero", "u", "12500"],
      ["Tenaza de armador 9\"", "u", "11800"],
      ["Disco diamantado continuo 115 mm", "u", "6900"],
      ["Disco de corte para metal 115 x 1,6 mm", "u", "1100"],
      ["Hormigonera 130 L 1 HP", "u", "480000"],
    ],
  },
  {
    category,
    subcategory: "Ferretería",
    codePrefix: "FER",
    supplier,
    rows: [
      ["Tarugo nylon 6 mm x 100 u", "u", "1600"],
      ["Tornillo fix 4x40 x 100 u", "u", "2100"],
      ["Tornillo fix 5x50 x 100 u", "u", "3200"],
      ["Varilla roscada 3/8\" x 1 m", "u", "2400"],
      ["Cinta aisladora 20 m", "u", "1500"],
      ["Cinta de teflón 3/4\" x 20 m", "u", "1100"],
      ["Electrodo 6013 2,5 mm", "kg", "7900"],
      ["Caño corrugado 3/4\" x 25 m", "u", "6900"],
      ["Media sombra 80 % ancho 4,20 m", "m", "5200"],
      ["Soga de polipropileno 8 mm", "m", "380"],
      ["Manguera de riego reforzada 3/4\"", "m", "1400"],
    ],
  },
];
