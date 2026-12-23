import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pglite ships a wasm build of postgres, keep it out of the bundle
  serverExternalPackages: ["@electric-sql/pglite"],
};

export default nextConfig;
