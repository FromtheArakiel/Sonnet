import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toolDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(toolDir, "..", "..");
const outdir = path.join(root, "src", "web", "dist");
const nodeModules = path.join(root, "modules", "web", "node_modules");
const require = createRequire(path.join(root, "modules", "web", "package.json"));
const { context, build } = require("esbuild");
const watch = process.argv.includes("--watch");

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await copyFile(
  path.join(root, "src", "frontend", "favicon.svg"),
  path.join(outdir, "favicon.svg"),
);

const indexPlugin = {
  name: "sonnet-index",
  setup(buildContext) {
    buildContext.onEnd(async (result) => {
      if (result.errors.length > 0 || !result.metafile) {
        return;
      }
      const outputGroups = Object.values(result.metafile.outputs);
      const mainGroup = outputGroups.find((output) => output.entryPoint === "src/frontend/main.js");
      if (!mainGroup) {
        throw new Error("esbuild did not report the main web entry");
      }
      const scriptPath = Object.keys(result.metafile.outputs).find((outputPath) =>
        outputPath.endsWith(".js") &&
        result.metafile.outputs[outputPath].entryPoint === "src/frontend/main.js",
      );
      const stylesheetPath = Object.keys(result.metafile.outputs).find((outputPath) =>
        outputPath.endsWith(".css") &&
        path.basename(outputPath).startsWith("main-"),
      );
      if (!scriptPath || !stylesheetPath) {
        throw new Error(`incomplete web output: js=${scriptPath}, css=${stylesheetPath}`);
      }
      const template = await readFile(path.join(root, "src", "frontend", "index.html"), "utf8");
      const relativeFile = (outputPath) =>
        "./" + path.relative(outdir, path.resolve(root, outputPath)).replaceAll("\\", "/");
      const html = template
        .replace("__MAIN_JS__", relativeFile(scriptPath))
        .replace("__MAIN_CSS__", relativeFile(stylesheetPath));
      await writeFile(path.join(outdir, "index.html"), html);
    });
  },
};

const options = {
  absWorkingDir: root,
  nodePaths: [nodeModules],
  entryPoints: { main: "src/frontend/main.js" },
  outdir,
  bundle: true,
  splitting: true,
  format: "esm",
  target: ["es2022"],
  entryNames: "assets/[name]-[hash]",
  chunkNames: "assets/[name]-[hash]",
  assetNames: "assets/[name]-[hash]",
  loader: {
    ".ttf": "file",
    ".woff": "file",
    ".woff2": "file",
  },
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  legalComments: "none",
  logLevel: "info",
  metafile: true,
  plugins: [indexPlugin],
};

const workerOptions = {
  absWorkingDir: root,
  nodePaths: [nodeModules],
  entryPoints: {
    "workers/editor": "src/frontend/workers/editor.js",
    "workers/json": "src/frontend/workers/json.js",
    "workers/css": "src/frontend/workers/css.js",
    "workers/html": "src/frontend/workers/html.js",
    "workers/typescript": "src/frontend/workers/typescript.js",
  },
  outdir: path.join(outdir, "assets", "workers"),
  bundle: true,
  splitting: true,
  format: "esm",
  target: ["es2022"],
  entryNames: "[name]",
  chunkNames: "chunk-[hash]",
  assetNames: "[name]-[hash]",
  loader: {
    ".ttf": "file",
    ".woff": "file",
    ".woff2": "file",
  },
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  legalComments: "none",
  logLevel: "info",
};

if (!watch) {
  await build(options);
  await build(workerOptions);
  process.exit(0);
}

const [mainContext, workerContext] = await Promise.all([context(options), context(workerOptions)]);
await Promise.all([mainContext.watch(), workerContext.watch()]);
console.log("Watching web sources. Embedded output is refreshed in src/web/dist.");
