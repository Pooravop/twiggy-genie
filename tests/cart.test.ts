import { beforeAll, describe, expect, it } from "vitest";
import { createUser } from "@/auth/users";
import { addToCart, cartHash, getCart } from "@/commerce/cart";
import { setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

const newUser = (city = "Bengaluru") =>
  createUser({ name: "T", diet: "nonveg", allergens: [], city, budget: 1000 });

describe("cart", () => {
  it("adds, increments, sets and removes", async () => {
    const user = await newUser();
    let cart = await addToCart(user, { dish_id: "D0001", quantity: 1 });
    expect(cart.items).toHaveLength(1);
    expect(cart.item_total).toBe(343);

    cart = await addToCart(user, { dish_id: "D0001", quantity: 1 });
    expect(cart.items[0].quantity).toBe(2);
    expect(cart.item_total).toBe(686);

    cart = await addToCart(user, { dish_id: "D0001", quantity: 1, mode: "set" });
    expect(cart.items[0].quantity).toBe(1);

    cart = await addToCart(user, { dish_id: "D0001", quantity: 0, mode: "set" });
    expect(cart.items).toHaveLength(0);
    expect(cart.restaurant).toBeNull();
  });

  it("uses the slowest dish for the eta", async () => {
    const user = await newUser();
    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    const cart = await addToCart(user, { dish_id: "D0002", quantity: 1 });
    expect(cart.prep_minutes).toBe(Math.max(...cart.items.map((i) => i.prep_minutes)));
    expect(cart.delivery_eta_minutes).toBe(cart.prep_minutes! + cart.travel_minutes!);
  });

  it("refuses a closed restaurant", async () => {
    const user = await newUser();
    // R013 has is_open: false
    await expect(addToCart(user, { dish_id: "D0301", quantity: 1 })).rejects.toMatchObject({
      code: "RESTAURANT_CLOSED",
    });
  });

  it("allows a dish from another city but warns", async () => {
    const user = await newUser("Mumbai");
    // D0001 is from R001 in Bengaluru, the dish the organiser's tests use
    const cart = await addToCart(user, { dish_id: "D0001", quantity: 1 });
    expect(cart.items).toHaveLength(1);
    expect(cart.warnings[0]).toContain("Bengaluru");

    const local = await addToCart(await newUser(), { dish_id: "D0001", quantity: 1 });
    expect(local.warnings).toEqual([]);
  });

  it("refuses an unknown dish", async () => {
    const user = await newUser();
    await expect(addToCart(user, { dish_id: "D9999", quantity: 1 })).rejects.toMatchObject({
      code: "DISH_NOT_FOUND",
    });
  });

  it("keeps one restaurant per cart unless asked to replace", async () => {
    const user = await newUser();
    await addToCart(user, { dish_id: "D0001", quantity: 1 }); // R001
    // D0151 is from R007, also in Bengaluru
    await expect(addToCart(user, { dish_id: "D0151", quantity: 1 })).rejects.toMatchObject({
      code: "CART_HAS_OTHER_RESTAURANT",
    });
    const cart = await addToCart(user, { dish_id: "D0151", quantity: 1, replace_cart: true });
    expect(cart.restaurant?.id).toBe("R007");
    expect(cart.items.map((i) => i.dish_id)).toEqual(["D0151"]);
  });

  it("caps quantity per dish", async () => {
    const user = await newUser();
    await expect(addToCart(user, { dish_id: "D0001", quantity: 21 })).rejects.toMatchObject({
      code: "QUANTITY_TOO_HIGH",
    });
  });

  it("one user never sees another user's cart", async () => {
    const a = await newUser();
    const b = await newUser();
    await addToCart(a, { dish_id: "D0001", quantity: 3 });
    expect((await getCart(b)).items).toHaveLength(0);
    expect((await getCart(a)).items[0].quantity).toBe(3);
  });

  it("cart hash changes when the cart changes", async () => {
    const user = await newUser();
    const h1 = cartHash(await addToCart(user, { dish_id: "D0001", quantity: 1 }));
    const h2 = cartHash(await addToCart(user, { dish_id: "D0001", quantity: 1 }));
    const h3 = cartHash(await getCart(user));
    expect(h1).not.toBe(h2);
    expect(h2).toBe(h3);
  });
});
