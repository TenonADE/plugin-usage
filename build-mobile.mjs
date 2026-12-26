// 移动版只加载内置的一份受信页面。与桌面共用页面、记录格式、去重和价格。
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { build, transform } from "esbuild";

const target = ["safari15", "chrome100"];
const entry = "src/ui/multi-host.html";
const asset = "../../mobile/assets/usage.html";
const js = await build({
  entryPoints: ["src/ui/mobile.ts"], bundle: true, minify: true, write: false,
  platform: "browser", target, format: "iife", charset: "utf8",
});
const script = js.outputFiles[0].text;
const hash = createHash("sha256").update(script).digest("base64");
const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + hash +
  "'; connect-src https://models.dev/api.json; base-uri 'none'; form-action 'none'";
const css = (await Promise.all(["panel", "mobile"].map(name => readFile("src/ui/" + name + ".css", "utf8")))).join("\n");
const style = (await transform(css, { loader: "css", minify: true, target, charset: "utf8" })).code;
const html = (await readFile(entry, "utf8"))
  .replace("<html>", '<html data-device="phone">')
  .replace(/<link rel="stylesheet".*?>/, () => `<meta http-equiv="Content-Security-Policy" content="${csp}"><style>${style}</style>`)
  .replace(/\n[ \t]*<script type="module".*?<\/script>/, "")
  .replace("</body>", () => `<script>${script}</script></body>`);
if (process.argv.includes("--check")) {
  if (html !== await readFile(asset, "utf8")) throw new Error("Run node build-mobile.mjs to refresh the mobile usage page");
} else await writeFile(asset, html);
