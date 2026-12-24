import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    // TOOL_LOG off keeps the test output readable, mcp.test turns it on where it checks it
    env: { PGLITE_DIR: "memory://", TOOL_LOG: "off" },
  },
});
