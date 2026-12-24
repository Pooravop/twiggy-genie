// Walks through all 8 MCP tools with a real MCP client, the same way the
// organiser's tests connect.
//   npx tsx scripts/mcp-smoke.ts http://localhost:3000
//   npx tsx scripts/mcp-smoke.ts https://<live url>
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");

async function main() {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }),
  });
  const { token } = await res.json();
  console.log("token ok:", typeof token === "string");

  const client = new Client({ name: "twiggy-smoke", version: "0.1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );

  const { tools } = await client.listTools();
  console.log("tools:", tools.map((t) => t.name).join(", "));

  async function call(name: string, args: Record<string, unknown> = {}) {
    const started = Date.now();
    const result = await client.callTool({ name, arguments: args });
    const ms = Date.now() - started;
    const text = (result.content as { text?: string }[])[0]?.text ?? "";
    console.log(`\n${name} ${JSON.stringify(args)} (${ms} ms)${result.isError ? " ERROR" : ""}`);
    console.log("  " + text.slice(0, 220));
    return result;
  }

  await call("search_restaurants", { veg_only: true, max_price: 300, limit: 2 });
  await call("get_menu", { restaurant_id: "R001" });
  await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
  await call("view_cart");
  await call("place_order", { confirmation_id: "conf_madeup" });
  const preview = await call("preview_order");
  const confirmationId = (preview.structuredContent as { confirmation_id: string }).confirmation_id;
  const placed = await call("place_order", { confirmation_id: confirmationId });
  const orderId = (placed.structuredContent as { order_id: number }).order_id;
  await call("track_order", { order_id: orderId });
  await call("cancel_order", { order_id: orderId });

  await client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
