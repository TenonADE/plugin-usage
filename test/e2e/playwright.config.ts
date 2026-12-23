import { defineConfig } from "../../../../desktop/node_modules/@playwright/test/index.mjs";

export default defineConfig({
  reporter: "list",
  outputDir: "/tmp/tn-w2-usage-plugins/results-usage",
  timeout: 60_000,
  expect: { timeout: 8_000 },
});
