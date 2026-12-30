import js from "@eslint/js";
import eslintPluginPrettier from "eslint-plugin-prettier/recommended";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

const OLD_COLOUR =
  "\\b(bg|text|border|ring|from|to|via|fill|stroke|divide)-(\\[#|(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9])";

export default tseslint.config(
  { ignores: ["dist", ".output", ".vinxi"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "server-only",
              message:
                "TanStack Start does not use the Next.js `server-only` package. Rename the module to `*.server.ts` or mark it with `@tanstack/react-start/server-only`.",
            },
          ],
        },
      ],
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  {
    // Colours come from the tokens in src/styles.css, so both themes and every screen stay alike.
    files: ["src/**/*.tsx"],
    ignores: [
      "**/*.test.tsx",
      // Paper and the strip over every page keep one look in both themes.
      "src/components/PrintFrame.tsx",
      "src/components/SimulationStrip.tsx",
      // The login page has a look of its own, dark in both themes.
      "src/routes/index.tsx",
      // On no screen at present.
      "src/components/PatientCommsInbox.tsx",
      "src/components/PatientReportedVitals.tsx",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...["Literal[value=", "TemplateElement[value.raw="].map((node) => ({
          selector: `${node}/${OLD_COLOUR}/]`,
          message:
            "Use a colour token (ink, line, surface, teal, critical, warning, success, info), not a palette class or a hex value.",
        })),
      ],
    },
  },
  eslintPluginPrettier,
);
