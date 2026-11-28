import type { ArticleGroup } from "../types";

const category = "Techos y estructuras";
const supplier = "aceros";

// Sheets are sold by unit of a given length; profiles and tubes by bar (12 m or 6 m).
export const roofingGroups: readonly ArticleGroup[] = [
  {
    category,
    subcategory: "Chapas acanaladas",
    codePrefix: "CHA",
    supplier,
    rows: [
      ["Chapa acanalada galvanizada C25 x 3,00 m", "u", "25200"],
      ["Chapa acanalada galvanizada C25 x 4,00 m", "u", "33600"],
      ["Chapa acanalada galvanizada C25 x 5,00 m", "u", "42000"],
      ["Chapa acanalada galvanizada C25 x 6,00 m", "u", "50400"],
      ["Chapa acanalada galvanizada C27 x 3,00 m", "u", "21300"],
      ["Chapa acanalada cincalum C25 x 3,00 m", "u", "26700"],
      ["Chapa acanalada cincalum C25 x 4,00 m", "u", "35600"],
    ],
  },
  {
    category,
    subcategory: "Chapas trapezoidales",
    codePrefix: "CHT",
    supplier,
    rows: [
      ["Chapa trapezoidal T101 cincalum C25 x 3,00 m", "u", "29400"],
      ["Chapa trapezoidal T101 cincalum C25 x 4,00 m", "u", "39200"],
      ["Chapa trapezoidal T101 cincalum C25 x 6,00 m", "u", "58800"],
      ["Chapa trapezoidal T101 prepintada negra C25 x 4,00 m", "u", "53600"],
      ["Chapa trapezoidal T101 prepintada negra C25 x 6,00 m", "u", "80400"],
      ["Chapa traslúcida acanalada fibra de vidrio x 3,00 m", "u", "21000"],
    ],
  },
  {
    category,
    subcategory: "Perfiles y tubos",
    codePrefix: "PER",
    supplier,
    rows: [
      ["Perfil C 80x40x15x2,0 mm x 12 m", "bar", "53500"],
      ["Perfil C 100x50x15x1,6 mm x 12 m", "bar", "54300"],
      ["Perfil C 100x50x15x2,0 mm x 12 m", "bar", "67300"],
      ["Perfil C 120x50x15x2,0 mm x 12 m", "bar", "73500"],
      ["Perfil C 140x60x20x2,0 mm x 12 m", "bar", "89100"],
      ["Perfil C 160x60x20x2,0 mm x 12 m", "bar", "95000"],
      ["Perfil C 160x60x20x2,5 mm x 12 m", "bar", "116800"],
      ["Perfil U 100x50x2,0 mm x 12 m", "bar", "59400"],
      ["Perfil U 120x50x2,0 mm x 12 m", "bar", "65500"],
      ["Tubo estructural 40x20x1,6 mm x 6 m", "bar", "14500"],
      ["Tubo estructural 40x40x1,6 mm x 6 m", "bar", "19500"],
      ["Tubo estructural 50x50x2,0 mm x 6 m", "bar", "30500"],
    ],
  },
  {
    category,
    subcategory: "Accesorios para techos",
    codePrefix: "TEA",
    supplier,
    rows: [
      ["Tornillo autoperforante 14x2\" con arandela x 100 u", "u", "9800"],
      ["Tornillo autoperforante 14x3\" con arandela x 100 u", "u", "13500"],
      ["Cumbrera galvanizada acanalada x 3 m", "u", "14500"],
      ["Babeta galvanizada x 3 m", "u", "9800"],
      ["Canaleta galvanizada desarrollo 33 x 3 m", "u", "11500"],
      ["Caño de bajada galvanizado 100 mm x 3 m", "u", "9900"],
      ["Burlete compriband acanalado x 1 m", "u", "950"],
    ],
  },
];
