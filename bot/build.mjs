// Bundles the service and the shared bot brain from web/src into one file (research R1).
import path from "node:path";
import { build } from "esbuild";

const here = import.meta.dirname;
await build({
  entryPoints: [path.join(here, "src/main.ts")],
  outfile: path.join(here, "dist/main.js"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  alias: { "@": path.resolve(here, "../web/src") },
  // npm packages stay in node_modules; only our own sources (bot/ and web/src) are bundled.
  external: ["viem", "viem/*", "@zama-fhe/relayer-sdk", "@zama-fhe/relayer-sdk/*"],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "info",
});
