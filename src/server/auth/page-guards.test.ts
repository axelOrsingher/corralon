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

  // With cacheComponents + partialPrefetching, a client navigation re-renders only below the
  // layout the two routes share, and a <Suspense> above it does not count (DECISIONES 88).
  // Every page reads the session (`requireArea`), so every segment directory that holds a page
  // (or a deeper one) needs its own loading.tsx boundary, or `next dev` logs "uncached data
  // during prerendering or a navigation".
  it("every segment directory with pages has a loading.tsx", () => {
    const dirs = new Set<string>();
    for (const [, file] of pages) {
      let dir = relative(appDir, file).split(sep).slice(0, -1);
      while (dir.length > 0) {
        dirs.add(dir.join(sep));
        dir = dir.slice(0, -1);
      }
    }
    const missing = [...dirs].filter((dir) => {
      try {
        readFileSync(`${appDir}${sep}${dir}${sep}loading.tsx`);
        return false;
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });
});
