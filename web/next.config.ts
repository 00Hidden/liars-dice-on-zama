import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

// The repository keeps one .env at its root . Copy only its NEXT_PUBLIC_* values into this
// process, so server secrets in that file (deployer, drip and bot keys) never enter the web build.
// On Vercel there is no such file; the variables come from the project settings.
const rootEnv = path.resolve(process.cwd(), "../.env");
const publicEnv: Record<string, string> = {};
if (existsSync(rootEnv)) {
  const parsed = parseEnv(readFileSync(rootEnv, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (key.startsWith("NEXT_PUBLIC_") && value !== undefined && process.env[key] === undefined)
      publicEnv[key] = value;
  }
}

// viem declares `mppx` as an optional peer and imports it from its "tempo" module, which wagmi's
// connectors reach. The app never uses it; without this alias webpack fails and Turbopack hangs.
const EMPTY = "./src/chain/empty-module.ts";
const OPTIONAL_PEERS = ["mppx/client"]; // the only specifier viem uses

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "standalone", // Docker image for Fly.io
  // Inlined into the client bundle at build time (only NEXT_PUBLIC_* values, see above).
  env: publicEnv,
  turbopack: {
    resolveAlias: Object.fromEntries(OPTIONAL_PEERS.map((m) => [m, EMPTY])),
  },
  webpack: (config: { resolve: { alias: Record<string, string | false> } }) => {
    for (const m of OPTIONAL_PEERS) config.resolve.alias[`${m}$`] = path.resolve(process.cwd(), EMPTY);
    return config;
  },
};

export default nextConfig;
