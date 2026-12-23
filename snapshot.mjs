import { writeFile } from "node:fs/promises";
import { download } from "./src/prices.ts";

const prices = await download();
const rows = Object.keys(prices).sort().map(id => `    ${JSON.stringify(id)}: ${JSON.stringify(prices[id])}`);
await writeFile("src/prices.json", `{
  "at": "${new Date().toISOString()}",
  "prices": {
${rows.join(",\n")}
  }
}
`);
