import { describe, expect, it } from "vitest";

import { es, t } from "@/i18n/es";

import { importFields } from "./fields";
import { suggestMapping, validateMapping } from "./mapping";
import { normalizeRows } from "./normalize";
import { parseFile } from "./parse-file";
import { buildTemplate } from "./templates";
import { IMPORT_KINDS } from "./types";

describe("buildTemplate", () => {
  for (const kind of IMPORT_KINDS) {
    for (const format of ["xlsx", "csv"] as const) {
      it(`${kind} (${format}): the template imports itself without errors`, async () => {
        const template = await buildTemplate(kind, format);
        expect(template.fileName).toBe(`${t(`import.templates.fileNames.${kind}`)}.${format}`);

        const file = await parseFile(template.bytes, template.fileName);
        const sheet = file.sheets[0]!;
        const fields = importFields(kind);
        expect(sheet.headers).toEqual(fields.map((spec) => t(spec.labelKey)));

        const mapping = suggestMapping(kind, sheet.headers);
        expect(Object.keys(mapping)).toHaveLength(fields.length);
        expect(validateMapping(kind, mapping)).toEqual({
          missingRequired: [],
          missingOneOf: [],
          sameColumn: [],
        });

        const result = normalizeRows(kind, sheet, mapping);
        const examples = Object.keys(es.import.examples[kind]).length;
        expect(examples).toBeGreaterThanOrEqual(2);
        expect(result.rows).toHaveLength(examples);
        expect(result.rows.filter((row) => !row.ok)).toEqual([]);
        expect(result.needsDecimalSeparator).toEqual([]);
      });
    }
  }

  it("xlsx: numbers are numeric cells and there is a notes sheet for every column", async () => {
    const template = await buildTemplate("articles");
    const file = await parseFile(template.bytes, template.fileName);

    expect(file.sheets.map((sheet) => sheet.name)).toEqual([
      t("import.templates.dataSheet"),
      t("import.templates.notesSheet"),
    ]);
    const [data, notes] = file.sheets;
    const costColumn = data!.headers.indexOf(t("import.fields.articles.cost.label"));
    expect(data!.rows[0]![costColumn]).toBe("9850.5");
    expect(data!.numeric[0]![costColumn]).toBe(true);

    const notesText = [notes!.headers, ...notes!.rows].flat().join("\n");
    for (const spec of importFields("articles")) {
      expect(notesText).toContain(t(spec.labelKey));
      expect(notesText).toContain(t(spec.helpKey));
    }
  });

  it("csv: ';' separated, UTF-8 with BOM, decimal commas", async () => {
    const template = await buildTemplate("supplier_price_list", "csv");
    expect([...template.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(template.bytes);
    expect(text).toContain("Código del proveedor;Código interno;Descripción;Costo\r\n");
    expect(text).toContain("MC-1001;CEM001;Cemento Portland x 50 kg;10342,50\r\n");
  });
});
