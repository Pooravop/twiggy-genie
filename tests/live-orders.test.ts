import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/orders/live/route";
import { createToken } from "@/auth/tokens";
import { createUser } from "@/auth/users";
import { addToCart } from "@/commerce/cart";
import { placeOrder, previewOrder } from "@/commerce/orders";
import { setupDb } from "./helpers";

beforeAll(setupDb, 60_000);
afterEach(() => vi.unstubAllEnvs());

async function readEvents(res: Response) {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((block) => block.startsWith("event: "))
    .map((block) => {
      const [event, data] = block.split("\n");
      return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
    });
}

describe("GET /api/orders/live", () => {
  it("needs a login", async () => {
    const res = await GET(new Request("http://x/api/orders/live"));
    expect(res.status).toBe(401);
  });

  it("pushes every status of a moving order, then says idle", async () => {
    // 1200x: a 40 minute order is done in about 2 seconds
    vi.stubEnv("SIM_SPEED", "1200");
    const user = await createUser({ name: "L", diet: "nonveg", allergens: [], city: "Bengaluru", address_line: "1", locality: "Koramangala", budget: 1000 });
    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    const { confirmation_id } = await previewOrder(user);
    const order = await placeOrder(user, { confirmation_id });
    const token = await createToken(user.id);

    const res = await GET(new Request("http://x/api/orders/live", { headers: { authorization: `Bearer ${token}` } }));
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const events = await readEvents(res);

    const statuses = events.filter((e) => e.event === "order").map((e) => e.data.status);
    expect(statuses.at(-1)).toBe("DELIVERED");
    expect(statuses).toContain("OUT_FOR_DELIVERY");
    expect(new Set(statuses).size).toBe(statuses.length);
    expect(events.every((e) => e.event === "idle" || e.data.order_id === order.order_id)).toBe(true);
    expect(events.at(-1)?.event).toBe("idle");
  }, 20_000);

  it("says idle straight away with no orders on the way", async () => {
    const user = await createUser({ name: "M", diet: "veg", allergens: [], city: "Pune", address_line: "1", locality: "Kothrud", budget: 500 });
    const token = await createToken(user.id);
    const res = await GET(new Request("http://x/api/orders/live", { headers: { authorization: `Bearer ${token}` } }));
    expect(await readEvents(res)).toEqual([{ event: "idle", data: {} }]);
  });
});
