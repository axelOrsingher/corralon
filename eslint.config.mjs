import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // The documents service is used through its index only: the low-level writes and the
  // "movements written by caller" capability (`internal.ts`, `write.ts`...) are for the
  // type-specific services in the same folder (docs/DECISIONES.md, decision 57).
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs}"],
    ignores: ["src/server/services/documents/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/services/documents/*",
                "./documents/*",
                "../documents/*",
                "!**/documents/index",
              ],
              message:
                "Import the documents service from its index; ./internal is only for the services in that folder.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
