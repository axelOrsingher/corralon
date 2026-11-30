import { t } from "@/i18n/es";

/** "u." / "bolsa": short unit names, the same the PDF prints. Usable on server and client. */
export function unitText(code: string): string {
  const units: Record<string, string> = {
    u: t("pdf.units.u"),
    bag: t("pdf.units.bag"),
    m3: t("pdf.units.m3"),
    m2: t("pdf.units.m2"),
    m: t("pdf.units.m"),
    kg: t("pdf.units.kg"),
    bar: t("pdf.units.bar"),
    l: t("pdf.units.l"),
  };
  return units[code] ?? code;
}
