/**
 * Generates the PWA icons in public/icons (T21, DECISIONES 15 and 90): a stack of bricks on the
 * app's dark color. Uses the `sharp` that Next.js already ships (no new dependency); run it only
 * when the icon changes and commit the PNGs:
 *
 *   pnpm exec tsx scripts/pwa-icons.ts
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
// sharp is a dependency of next, not of the app: resolve it from next's location.
const sharpPath = require.resolve("sharp", { paths: [require.resolve("next")] });
/** The little of sharp's API this script uses (it is not a direct dependency: no types). */
type Sharp = (input: Buffer) => {
  resize: (width: number, height: number) => {
    png: (options: { compressionLevel: number }) => { toFile: (path: string) => Promise<unknown> };
  };
};
const sharp = require(sharpPath) as Sharp;

const BACKGROUND = "#171717";
const BRICK = "#f59e0b";
const MORTAR = "#171717";

/**
 * The icon as SVG on a 512 grid. `scale` < 1 shrinks the bricks toward the center (maskable
 * icons: everything inside the 80 % safe zone, background full bleed).
 */
function iconSvg(scale: number, rounded: boolean): string {
  const size = 512;
  const brickW = 150;
  const brickH = 70;
  const gap = 14;
  const rows = [
    [-1, 0, 1].map((i) => i * (brickW + gap)),
    [-0.5, 0.5].map((i) => i * (brickW + gap)),
    [0].map((i) => i * (brickW + gap)),
  ].reverse();
  const totalH = rows.length * brickH + (rows.length - 1) * gap;
  const top = (size - totalH) / 2;
  const rects = rows
    .flatMap((row, r) =>
      row.map((offset) => {
        const x = size / 2 + offset - brickW / 2;
        const y = top + r * (brickH + gap);
        return `<rect x="${x}" y="${y}" width="${brickW}" height="${brickH}" rx="10" fill="${BRICK}" stroke="${MORTAR}" stroke-width="2"/>`;
      }),
    )
    .join("");
  const transform = `translate(${(size * (1 - scale)) / 2} ${(size * (1 - scale)) / 2}) scale(${scale})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect width="${size}" height="${size}" rx="${rounded ? 96 : 0}" fill="${BACKGROUND}"/>
    <g transform="${transform}">${rects}</g>
  </svg>`;
}

async function main() {
  const dir = join(process.cwd(), "public", "icons");
  mkdirSync(dir, { recursive: true });
  const outputs: { file: string; size: number; svg: string }[] = [
    { file: "icon-192.png", size: 192, svg: iconSvg(0.92, true) },
    { file: "icon-512.png", size: 512, svg: iconSvg(0.92, true) },
    { file: "icon-maskable-512.png", size: 512, svg: iconSvg(0.7, false) },
  ];
  for (const { file, size, svg } of outputs) {
    await sharp(Buffer.from(svg)).resize(size, size).png({ compressionLevel: 9 }).toFile(join(dir, file));
    console.log(`public/icons/${file}`);
  }
}

void main();
