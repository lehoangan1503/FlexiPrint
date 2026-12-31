/**
 * Bundle server/print-worker/worker.ts into print-worker/worker.mjs (git-ignored; the Dockerfile runs this).
 *
 *   npm run build:print-worker
 */

import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
await build({
  entryPoints: [path.join(root, "server", "print-worker", "worker.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node22"],
  external: ["@napi-rs/canvas"],
  outfile: path.resolve(root, "..", "print-worker", "worker.mjs"),
  define: { "process.env.NEXT_PUBLIC_DB_SCHEMA": '""' },
});
console.log("[ct] built print-worker/worker.mjs");
