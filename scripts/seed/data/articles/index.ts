import type { VatRate } from "../../../../src/domain";
import type { ArticleGroup, SupplierKey, UnitCode } from "../types";

import { aggregateGroups } from "./aggregates";
import { binderGroups } from "./binders";
import { brickGroups } from "./bricks";
import { drywallGroups } from "./drywall";
import { hardwareGroups } from "./hardware";
import { paintGroups } from "./paints";
import { plumbingGroups } from "./plumbing";
import { roofingGroups } from "./roofing";
import { steelGroups } from "./steel";
import { tileGroups } from "./tiles";
import { timberGroups } from "./timber";
import { waterproofingGroups } from "./waterproofing";

/** Every article group, in catalog order. Costs are without VAT, at late-2026 peso levels. */
export const ARTICLE_GROUPS: readonly ArticleGroup[] = [
  ...binderGroups,
  ...aggregateGroups,
  ...brickGroups,
  ...steelGroups,
  ...roofingGroups,
  ...plumbingGroups,
  ...drywallGroups,
  ...waterproofingGroups,
  ...paintGroups,
  ...tileGroups,
  ...timberGroups,
  ...hardwareGroups,
];

export interface ArticleSeed {
  code: string;
  description: string;
  category: string;
  subcategory: string;
  unit: UnitCode;
  supplier: SupplierKey;
  vatRate: VatRate;
  /** Current cost without VAT. */
  cost: string;
}

/** Flattens the groups into articles with their stable code (prefix + position in the group). */
export function buildArticleSeeds(groups: readonly ArticleGroup[] = ARTICLE_GROUPS): ArticleSeed[] {
  // The seed resolves an article's category by subcategory name alone, so a name repeated
  // under two parents would silently put articles in the wrong branch.
  const parentOf = new Map<string, string>();
  for (const group of groups) {
    const parent = parentOf.get(group.subcategory);
    if (parent !== undefined && parent !== group.category) {
      throw new Error(
        `Seed data: subcategory "${group.subcategory}" appears under "${parent}" and "${group.category}".`,
      );
    }
    parentOf.set(group.subcategory, group.category);
  }

  return groups.flatMap((group) =>
    group.rows.map(([description, unit, cost], index) => ({
      code: `${group.codePrefix}${String(index + 1).padStart(3, "0")}`,
      description,
      category: group.category,
      subcategory: group.subcategory,
      unit,
      supplier: group.supplier,
      // Building materials are all taxed at the general rate (DECISIONES 34).
      vatRate: group.vatRate ?? "21",
      cost,
    })),
  );
}
