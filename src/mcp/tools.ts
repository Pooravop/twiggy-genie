import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { User } from "@/auth/users";
import { addToCart, getCart } from "@/commerce/cart";
import { getMenu, searchRestaurants } from "@/commerce/catalogue";
import { deliverToUser } from "@/commerce/deliver-to";
import { CommerceError } from "@/commerce/errors";
import { CONFIRMATION_TTL_MINUTES, cancelOrder, placeOrder, previewOrder, trackOrder } from "@/commerce/orders";
import { logToolCall } from "./log";
import { CartOutput, MenuOutput, OrderOutput, PreviewOutput, SearchOutput } from "./schemas";

function ok<T extends Record<string, unknown>>(data: T) {
  return {
    structuredContent: data,
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function refused(err: CommerceError) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: `${err.code}: ${err.message}` }],
  };
}

// Runs a tool body and turns a CommerceError into a readable tool error.
// Anything else is a real bug and is left to the SDK to report.
async function run<T extends Record<string, unknown>>(tool: string, userId: number, fn: () => Promise<T>) {
  const started = performance.now();
  let result = "ok";
  try {
    return ok(await fn());
  } catch (err) {
    if (!(err instanceof CommerceError)) {
      result = "exception";
      throw err;
    }
    result = err.code;
    return refused(err);
  } finally {
    logToolCall(tool, userId, result, performance.now() - started);
  }
}

// One server per request, bound to the user who owns the bearer token. No tool
// takes a user id or an address, so a tool can only ever act for this user.
export function createTwiggyServer(user: User) {
  const server = new McpServer({ name: "twiggy", version: "0.1.0" });
  const to = deliverToUser(user);
  const call = <T extends Record<string, unknown>>(tool: string, fn: () => Promise<T>) => run(tool, user.id, fn);

  server.registerTool(
    "search_restaurants",
    {
      title: "Search restaurants",
      description:
        "Find restaurants that deliver to the user's address, with matching dishes and delivery ETA. " +
        "Dishes that break the user's diet or contain their allergens are never shown; " +
        "hidden_for_your_profile says how many were left out and why. " +
        "All filters are optional. query matches dish names and cuisine, for example 'paneer biryani' or 'dessert'. " +
        "Use restaurant for a restaurant name.",
      inputSchema: {
        query: z.string().max(100).optional(),
        restaurant: z.string().max(60).optional().describe("restaurant name the user mentioned, e.g. Chaat Hub 1"),
        cuisine: z.string().max(40).optional().describe("one of North Indian, South Indian, Chinese, Biryani, Street Food, Healthy, Desserts, Seafood. For moods like 'light' or 'spicy' use the other filters"),
        veg_only: z.boolean().optional(),
        max_price: z.number().int().positive().optional().describe("max price of a single dish, in rupees"),
        min_rating: z.number().min(0).max(5).optional(),
        max_eta_minutes: z.number().int().positive().optional(),
        min_spice_level: z.number().int().min(1).max(5).optional().describe("1 mild to 5 very spicy"),
        max_spice_level: z.number().int().min(1).max(5).optional().describe("for 'less spicy' requests"),
        exclude_allergens: z
          .array(z.string())
          .optional()
          .describe("extra allergens the user mentioned in chat. The profile's allergens are always excluded anyway"),
        limit: z.number().int().min(1).max(20).default(8),
      },
      outputSchema: SearchOutput,
      annotations: { readOnlyHint: true },
    },
    ({ limit, ...filters }) =>
      call("search_restaurants", async () => {
        const found = await searchRestaurants(to, filters, user);
        return {
          deliver_to: user.address,
          diet: user.diet,
          allergens: user.allergens,
          results: found.results.slice(0, limit),
          hidden_for_your_profile: found.hidden_for_your_profile,
          ...(found.note && { note: found.note }),
        };
      }),
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get menu",
      description:
        "Menu of one restaurant with price, diet, allergens and delivery ETA per dish. " +
        "Dishes unsafe for the user are left out and counted in hidden_for_your_profile.",
      inputSchema: { restaurant_id: z.string().describe("e.g. R001") },
      outputSchema: MenuOutput,
      annotations: { readOnlyHint: true },
    },
    ({ restaurant_id }) =>
      call("get_menu", async () => {
        const menu = await getMenu(restaurant_id, to, user);
        if (!menu) throw new CommerceError("RESTAURANT_NOT_FOUND", `No restaurant with id ${restaurant_id}.`);
        return menu;
      }),
  );

  server.registerTool(
    "add_to_cart",
    {
      title: "Add to cart",
      description:
        "Add a dish to the cart, or change its quantity. mode 'add' (default) adds to what is there, " +
        "mode 'set' sets the quantity, and 'set' with quantity 0 removes the dish. " +
        "A cart holds dishes from one restaurant only.",
      inputSchema: {
        dish_id: z.string().describe("e.g. D0001"),
        quantity: z.number().int().min(0).max(20).default(1),
        mode: z.enum(["add", "set"]).default("add"),
        replace_cart: z
          .boolean()
          .optional()
          .describe("empty a cart from another restaurant first. Only after the user agreed"),
      },
      outputSchema: CartOutput,
    },
    (input) => call("add_to_cart", () => addToCart(user, input)),
  );

  server.registerTool(
    "view_cart",
    {
      title: "View cart",
      description: "Current cart with item total and delivery ETA.",
      inputSchema: {},
      outputSchema: CartOutput,
      annotations: { readOnlyHint: true },
    },
    () => call("view_cart", () => getCart(user)),
  );

  server.registerTool(
    "preview_order",
    {
      title: "Preview order",
      description:
        `Price up the cart and get a confirmation_id (valid ${CONFIRMATION_TTL_MINUTES} minutes). Show the preview to the user ` +
        "and wait for an explicit yes. place_order will not work without this id, and any cart change makes it invalid.",
      inputSchema: {},
      outputSchema: PreviewOutput,
    },
    () => call("preview_order", () => previewOrder(user)),
  );

  server.registerTool(
    "place_order",
    {
      title: "Place order",
      description:
        "Place the order shown in preview_order. Only call this after the user said yes to that preview. " +
        "Totals above Rs 2000 also need confirm_high_total: true, sent only after the user confirmed the amount a second time.",
      inputSchema: {
        confirmation_id: z.string(),
        confirm_high_total: z.boolean().optional(),
      },
      outputSchema: OrderOutput,
      annotations: { destructiveHint: true },
    },
    (input) => call("place_order", () => placeOrder(user, input)),
  );

  server.registerTool(
    "track_order",
    {
      title: "Track order",
      description: "Status and expected delivery time of an order. Leave order_id out for the latest order.",
      inputSchema: { order_id: z.number().int().positive().optional() },
      outputSchema: OrderOutput,
      annotations: { readOnlyHint: true },
    },
    ({ order_id }) => call("track_order", () => trackOrder(user, order_id)),
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel order",
      description: "Cancel an order. Only works before the kitchen starts cooking (status PLACED or ACCEPTED).",
      inputSchema: { order_id: z.number().int().positive() },
      outputSchema: OrderOutput,
      annotations: { destructiveHint: true },
    },
    ({ order_id }) => call("cancel_order", () => cancelOrder(user, order_id)),
  );

  return server;
}
