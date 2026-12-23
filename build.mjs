import { copyFile, mkdir, rm } from "node:fs/promises";
import { build } from "esbuild";

await rm("package", { recursive: true, force: true });
await mkdir("package/ui", { recursive: true });
await build({
  entryPoints: ["src/main.ts"], outfile: "package/dist/main.mjs",
  platform: "node", target: "node24", format: "esm", bundle: true, logLevel: "warning",
});
await build({
  entryPoints: ["src/ui/panel.ts"], outdir: "package/ui",
  platform: "browser", target: "chrome140", format: "esm", bundle: true, minify: true, logLevel: "warning",
});
for (const file of ["tenon-plugin.json", "LICENSE", "NOTICE"]) await copyFile(file, `package/${file}`);
for (const file of ["multi-host.html", "panel.css"]) await copyFile(`src/ui/${file}`, `package/ui/${file}`);
