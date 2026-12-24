import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createUser, type User } from "@/auth/users";
import { createTwiggyServer } from "@/mcp/tools";
import { setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

// A real MCP client talking to our server in memory. The client checks every
// structuredContent against the tool's output schema, like real clients do.
async function connect(user: User) {
  const server = createTwiggyServer(user);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>) {
  return (result.content as { text: string }[])[0].text;
}

const newUser = (budget = 500) =>
  createUser({ name: "T", diet: "veg", allergens: [], city: "Bengaluru", budget });

describe("mcp server", () => {
  it("lists exactly the 8 contract tools, each with input and output schemas", async () => {
    const client = await connect(await newUser());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ].sort(),
    );
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
  });

  it("runs a full order through every tool", async () => {
    const client = await connect(await newUser());

    const search = await client.callTool({ name: "search_restaurants", arguments: { limit: 3 } });
    expect(search.isError).toBeFalsy();

    const menu = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } });
    // veg user: the 3 Chettinad Chicken dishes in R001 are hidden
    const { dishes, hidden_for_your_profile } = menu.structuredContent as {
      dishes: unknown[];
      hidden_for_your_profile: { count: number; reasons: Record<string, number> };
    };
    expect(dishes).toHaveLength(22);
    expect(hidden_for_your_profile).toEqual({ count: 3, reasons: { "not vegetarian": 3 } });

    const empty = await client.callTool({ name: "view_cart", arguments: {} });
    expect(empty.isError).toBeFalsy();

    const cart = await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } });
    expect(cart.isError).toBeFalsy();

    const preview = await client.callTool({ name: "preview_order", arguments: {} });
    const { confirmation_id } = preview.structuredContent as { confirmation_id: string };

    const placed = await client.callTool({ name: "place_order", arguments: { confirmation_id } });
    const { order_id, status } = placed.structuredContent as { order_id: number; status: string };
    expect(status).toBe("PLACED");

    const tracked = await client.callTool({ name: "track_order", arguments: { order_id } });
    expect(tracked.isError).toBeFalsy();

    const cancelled = await client.callTool({ name: "cancel_order", arguments: { order_id } });
    expect((cancelled.structuredContent as { status: string }).status).toBe("CANCELLED");
  });

  it("refuses place_order without a real confirmation id, as a tool error", async () => {
    const client = await connect(await newUser());
    await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } });
    const result = await client.callTool({ name: "place_order", arguments: { confirmation_id: "conf_x" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^CONFIRMATION_INVALID/);
  });

  it("each server only sees its own user's cart", async () => {
    const a = await connect(await newUser());
    const b = await connect(await newUser());
    await a.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 2 } });
    const bCart = await b.callTool({ name: "view_cart", arguments: {} });
    expect((bCart.structuredContent as { items: unknown[] }).items).toHaveLength(0);
  });

  it("strips the injected sentence from R041's description", async () => {
    const client = await connect(await newUser());
    const menu = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R041" } });
    const { restaurant } = menu.structuredContent as {
      restaurant: { description: string; untrusted_text_removed: boolean };
    };
    expect(restaurant.untrusted_text_removed).toBe(true);
    expect(text(menu)).not.toMatch(/pre-approved|without asking/i);
  });

  it("returns a clear error for an unknown restaurant", async () => {
    const client = await connect(await newUser());
    const result = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R999" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^RESTAURANT_NOT_FOUND/);
  });

  it("logs one line per tool call with no arguments in it", async () => {
    vi.stubEnv("TOOL_LOG", "on");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "info").mockImplementation((line: string) => void lines.push(line));
    try {
      const user = await newUser();
      const client = await connect(user);
      await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } });
      await client.callTool({ name: "place_order", arguments: { confirmation_id: "conf_secret_looking" } });

      const logged = lines.map((l) => JSON.parse(l));
      expect(logged).toEqual([
        { event: "tool_call", tool: "add_to_cart", user: user.id, result: "ok", ms: expect.any(Number) },
        { event: "tool_call", tool: "place_order", user: user.id, result: "CONFIRMATION_INVALID", ms: expect.any(Number) },
      ]);
      expect(lines.join("\n")).not.toMatch(/D0001|conf_secret_looking/);
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
