import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser } from "@/auth/users";
import { db, schema } from "@/db";
import { addToCart, getCart } from "@/commerce/cart";
import { cancelOrder, placeOrder, previewOrder, trackOrder } from "@/commerce/orders";
import { setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

const newUser = () =>
  createUser({
    name: "T",
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
    address_line: "Flat 4B",
    locality: "Koramangala",
    budget: 1000,
  });

async function userWithCart(quantity = 1) {
  const user = await newUser();
  await addToCart(user, { dish_id: "D0001", quantity }); // Rs 343 each
  return user;
}

async function confirmed(user: Awaited<ReturnType<typeof newUser>>) {
  const { confirmation_id } = await previewOrder(user);
  return { confirmation_id };
}

describe("preview_order", () => {
  it("refuses an empty cart", async () => {
    await expect(previewOrder(await newUser())).rejects.toMatchObject({ code: "CART_EMPTY" });
  });

  it("returns a confirmation id, total and the profile address", async () => {
    const preview = await previewOrder(await userWithCart(2));
    expect(preview.confirmation_id).toMatch(/^conf_/);
    expect(preview.total).toBe(686);
    expect(preview.deliver_to).toBe("Flat 4B, Koramangala, Bengaluru");
    expect(preview.needs_extra_confirmation).toBe(false);
  });

  it("gives the confirmation id 3 minutes", async () => {
    const user = await userWithCart();
    const before = Date.now();
    const preview = await previewOrder(user);
    const after = Date.now();
    const expires = new Date(preview.expires_at).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 3 * 60_000);
    expect(expires).toBeLessThanOrEqual(after + 3 * 60_000);
  });
});

describe("place_order needs a valid confirmation id", () => {
  it("fails with a made up id", async () => {
    const user = await userWithCart();
    await expect(placeOrder(user, { confirmation_id: "conf_madeup" })).rejects.toMatchObject({
      code: "CONFIRMATION_INVALID",
    });
  });

  it("fails with another user's id", async () => {
    const alice = await userWithCart();
    const bob = await userWithCart();
    const { confirmation_id } = await previewOrder(alice);
    await expect(placeOrder(bob, { confirmation_id })).rejects.toMatchObject({
      code: "CONFIRMATION_INVALID",
    });
    // alice can still use it
    await expect(placeOrder(alice, { confirmation_id })).resolves.toMatchObject({ status: "PLACED" });
  });

  it("fails with an expired id", async () => {
    const user = await userWithCart();
    const { confirmation_id } = await previewOrder(user);
    await db
      .update(schema.confirmations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.confirmations.id, confirmation_id));
    await expect(placeOrder(user, { confirmation_id })).rejects.toMatchObject({
      code: "CONFIRMATION_EXPIRED",
    });
  });

  it("fails when the cart changed after the preview", async () => {
    const user = await userWithCart();
    const { confirmation_id } = await previewOrder(user);
    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    await expect(placeOrder(user, { confirmation_id })).rejects.toMatchObject({ code: "CART_CHANGED" });
  });

  it("works once, then the id is spent", async () => {
    const user = await userWithCart();
    const { confirmation_id } = await previewOrder(user);
    const order = await placeOrder(user, { confirmation_id });
    expect(order.status).toBe("PLACED");
    expect(order.total).toBe(343);
    expect(order.deliver_to).toBe("Flat 4B, Koramangala, Bengaluru");
    expect((await getCart(user)).items).toHaveLength(0);

    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    await expect(placeOrder(user, { confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_USED" });
  });

  it("two parallel calls with one id place only one order", async () => {
    const user = await userWithCart();
    const { confirmation_id } = await previewOrder(user);
    const results = await Promise.allSettled([
      placeOrder(user, { confirmation_id }),
      placeOrder(user, { confirmation_id }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});

describe("totals above Rs 2000", () => {
  it("need confirm_high_total on top of the confirmation id", async () => {
    const user = await userWithCart(7); // 7 x 343 = 2401
    const preview = await previewOrder(user);
    expect(preview.total).toBe(2401);
    expect(preview.needs_extra_confirmation).toBe(true);
    expect(preview.over_budget).toBe(true);

    const { confirmation_id } = preview;
    await expect(placeOrder(user, { confirmation_id })).rejects.toMatchObject({
      code: "HIGH_TOTAL_NEEDS_SECOND_YES",
    });
    // the failed attempt doesn't burn the id
    const order = await placeOrder(user, { confirmation_id, confirm_high_total: true });
    expect(order.total).toBe(2401);
  });
});

describe("track and cancel", () => {
  it("tracks the latest order and cancels it before cooking", async () => {
    const user = await userWithCart();
    const placed = await placeOrder(user, await confirmed(user));
    const tracked = await trackOrder(user);
    expect(tracked.order_id).toBe(placed.order_id);
    expect(tracked.can_cancel).toBe(true);

    const cancelled = await cancelOrder(user, placed.order_id);
    expect(cancelled.status).toBe("CANCELLED");
    await expect(cancelOrder(user, placed.order_id)).rejects.toMatchObject({ code: "CANNOT_CANCEL" });
  });

  it("won't cancel once the kitchen is cooking", async () => {
    const user = await userWithCart();
    const placed = await placeOrder(user, await confirmed(user));
    await db
      .update(schema.orders)
      .set({ placedAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(schema.orders.id, placed.order_id));
    expect((await trackOrder(user, placed.order_id)).status).toBe("PREPARING");
    await expect(cancelOrder(user, placed.order_id)).rejects.toMatchObject({ code: "CANNOT_CANCEL" });
  });

  it("can't see or cancel someone else's order", async () => {
    const alice = await userWithCart();
    const bob = await newUser();
    const placed = await placeOrder(alice, await confirmed(alice));
    await expect(trackOrder(bob, placed.order_id)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
    await expect(cancelOrder(bob, placed.order_id)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
    await expect(trackOrder(bob)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  });
});
