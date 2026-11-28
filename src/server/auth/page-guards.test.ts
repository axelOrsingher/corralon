import { readdirSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { areaOfPath } from "@/domain/access";

const appDir = fileURLToPath(new URL("../../app/(app)", import.meta.url));

/** Every page.tsx below the authenticated route group, as [route, absolute file]. */
function findPages(): [route: string, file: string][] {
  return readdirSync(appDir, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.split(sep).at(-1) === "page.tsx")
    .map((entry): [string, string] => {
      const file = `${appDir}${sep}${entry}`;
      const segments = relative(appDir, file).split(sep).slice(0, -1);
      return [`/${segments.join("/")}`, file];
    })
    .sort(([a], [b]) => a.localeCompare(b));
}

describe("page guards", () => {
  const pages = findPages();

  it("finds the pages of the three areas", () => {
    expect(pages.length).toBeGreaterThanOrEqual(15);
    expect(new Set(pages.map(([route]) => areaOfPath(route)))).toEqual(
      new Set(["counter", "warehouse", "admin"]),
    );
  });

  // A layout guard does not protect the pages below it (DECISIONES 36): each page calls
  // requireArea itself, with the area its URL belongs to.
  it.each(pages)("%s calls requireArea with the area of its path", (route, file) => {
    const area = areaOfPath(route);
    expect(area, `${route} is outside every area`).not.toBeNull();

    const source = readFileSync(file, "utf8");
    const calls = [...source.matchAll(/await requireArea\(\s*"([^"]+)"\s*\)/g)].map(
      (match) => match[1],
    );
    expect(calls.length, `${route} does not call requireArea`).toBeGreaterThan(0);
    expect(new Set(calls)).toEqual(new Set([area]));
  });
});
