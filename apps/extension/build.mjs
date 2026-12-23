import { cp, mkdir, rm } from "node:fs/promises";
import { build } from "esbuild";
import { generateIcons } from "./scripts/generate-icons.mjs";

const dev = process.argv.includes("--dev");
const outdir = "dist";

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const define = { __TRACE_DEV__: JSON.stringify(dev) };
const common = {
  bundle: true,
  platform: "browser",
  target: "chrome116",
  format: "esm",
  define,
  sourcemap: dev,
  minify: !dev,
  logLevel: "info",
};

await Promise.all([
  build({
    ...common,
    entryPoints: ["src/background/index.ts"],
    outfile: `${outdir}/background.js`,
  }),
  build({
    ...common,
    entryPoints: ["src/popup/main.tsx"],
    outfile: `${outdir}/popup.js`,
    jsx: "automatic",
    loader: { ".css": "css" },
  }),
  build({
    ...common,
    entryPoints: ["src/content/index.ts"],
    outfile: `${outdir}/content.js`,
    format: "iife",
  }),
]);

await cp(dev ? "manifest.dev.json" : "manifest.json", `${outdir}/manifest.json`);
await cp("src/popup/popup.html", `${outdir}/popup.html`);
await generateIcons(`${outdir}/icons`);

console.log(`TRACE extension built (${dev ? "dev" : "production"}) -> ${outdir}`);
