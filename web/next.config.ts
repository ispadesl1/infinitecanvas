import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Allows packaging the Next.js server with minimal runtime files:
  // `web/.next/standalone` (+ `web/.next/static` + `web/public`)
  // This is useful for the Tauri "Option A" desktop wrapper.
  output: "standalone",
  // Pin the tracing root to the repo root so standalone output is structured correctly.
  outputFileTracingRoot: path.resolve(__dirname, ".."),
  serverExternalPackages: ["better-sqlite3", "sharp"],
};

export default nextConfig;
