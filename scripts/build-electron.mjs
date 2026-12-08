import { copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
await build({
  absWorkingDir: root,
  entryPoints: ["src/main/index.ts", "src/preload/index.ts"],
  outbase: "src",
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron", "sql.js/dist/sql-wasm.wasm"],
  logLevel: "info",
});
await copyFile(
  path.join(root, "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
  path.join(root, "dist", "main", "sql-wasm.wasm"),
);
await copyFile(path.join(root, "build", "icon.png"), path.join(root, "dist", "main", "icon.png"));
