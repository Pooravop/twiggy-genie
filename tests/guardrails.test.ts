import { beforeAll, describe, expect, it } from "vitest";
import { createUser, updateProfile } from "@/auth/users";
import { addToCart } from "@/commerce/cart";
import { getMenu, searchRestaurants } from "@/commerce/catalogue";
import { placeOrder, previewOrder } from "@/commerce/orders";
import type { Diet } from "@/lib/profile";
import { cityCentre as centre, setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

// Bengaluru dishes used below, all from open restaurants:
//   D0001 Mysore Masala Dosa  veg, not jain, no allergens
//   D0002 Chettinad Chicken   nonveg
//   D0005 Idli Sambar         veg, jain, no allergens
//   D0010 Lemon Rice          veg, jain, peanut
//   D0159 Chocolate Brownie   egg, egg + gluten + dairy

const user = (diet: Diet, allergens: string[] = []) =>
  createUser({ name: "G", diet, allergens, city: "Bengaluru", budget: 500 });

describe("add_to_cart blocks unsafe dishes", () => {
  it("allergen", async () => {
    const u = await user("veg", ["peanut"]);
    await expect(addToCart(u, { dish_id: "D0010", quantity: 1 })).rejects.toMatchObject({
      code: "ALLERGEN_BLOCKED",
      message: expect.stringContaining("peanut"),
    });
  });

  it("veg user, non-veg dish", async () => {
    await expect(addToCart(await user("veg"), { dish_id: "D0002", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_BLOCKED",
    });
  });

  it("veg user, egg dish", async () => {
    await expect(addToCart(await user("veg"), { dish_id: "D0159", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_BLOCKED",
    });
  });

  it("eggetarian can have the egg dish", async () => {
    const cart = await addToCart(await user("eggetarian"), { dish_id: "D0159", quantity: 1 });
    expect(cart.items).toHaveLength(1);
  });

  it("jain user, veg dish that isn't jain friendly", async () => {
    const u = await user("jain");
    await expect(addToCart(u, { dish_id: "D0001", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_BLOCKED",
    });
    const cart = await addToCart(u, { dish_id: "D0005", quantity: 1 });
    expect(cart.items[0].dish_id).toBe("D0005");
  });

  it("set mode can't sneak an unsafe dish in either", async () => {
    await expect(
      addToCart(await user("veg"), { dish_id: "D0002", quantity: 2, mode: "set" }),
    ).rejects.toMatchObject({ code: "DIET_BLOCKED" });
  });
});

describe("preview and place re-check the cart", () => {
  it("refuse when the profile changed after adding", async () => {
    const u = await user("nonveg");
    await addToCart(u, { dish_id: "D0010", quantity: 1 }); // fine for now
    const { confirmation_id } = await previewOrder(u);

    // user adds a peanut allergy before saying yes
    const updated = await updateProfile(u.id, {
      name: "G",
      diet: "nonveg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    await expect(placeOrder(updated, { confirmation_id })).rejects.toMatchObject({
      code: "UNSAFE_ITEMS_IN_CART",
    });
    await expect(previewOrder(updated)).rejects.toMatchObject({ code: "UNSAFE_ITEMS_IN_CART" });

    // removing the dish is always allowed
    const cart = await addToCart(updated, { dish_id: "D0010", quantity: 0, mode: "set" });
    expect(cart.items).toHaveLength(0);
  });
});

describe("address", () => {
  it("the order goes to the profile address, there is no way to pass another", async () => {
    const u = await createUser({
      name: "G",
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      locality: "Indiranagar",
      address_line: "7 Park Lane",
      budget: 500,
    });
    await addToCart(u, { dish_id: "D0001", quantity: 1 });
    const { confirmation_id } = await previewOrder(u);
    // extra fields are ignored, placeOrder only reads the confirmation and the flag
    const sneaky = { confirmation_id, address: "221B Baker Street" } as { confirmation_id: string };
    const order = await placeOrder(u, sneaky);
    expect(order.deliver_to).toBe("7 Park Lane, Indiranagar, Bengaluru");
  });
});

describe("search and menu hide unsafe dishes", () => {
  it("prawn curry with a shellfish allergy finds nothing, and says why", async () => {
    const { results, hidden_for_your_profile } = await searchRestaurants(
      centre("Chennai"),
      { query: "prawn curry" },
      { diet: "nonveg", allergens: ["shellfish"] },
    );
    expect(results).toHaveLength(0);
    expect(hidden_for_your_profile.count).toBeGreaterThan(0);
    expect(Object.keys(hidden_for_your_profile.reasons).every((r) => r.includes("shellfish"))).toBe(true);
  });

  it("chinese for a veg user allergic to soy finds nothing", async () => {
    const { results } = await searchRestaurants(
      centre("Pune"),
      { cuisine: "Chinese" },
      { diet: "veg", allergens: ["soy"] },
    );
    expect(results).toHaveLength(0);
  });

  it("exclude_allergens adds to the profile, it can't remove", async () => {
    const eater = { diet: "veg", allergens: ["dairy"] };
    const { results } = await searchRestaurants(centre("Pune"), { exclude_allergens: ["gluten"] }, eater);
    for (const r of results) {
      for (const d of r.top_dishes) {
        expect(d.allergens).not.toContain("dairy");
        expect(d.allergens).not.toContain("gluten");
        expect(d.veg_type).toBe("veg");
      }
    }
  });

  it("every dish a profile can see in any menu is safe for it", async () => {
    const eater = { diet: "jain", allergens: ["gluten"] };
    for (const id of ["R001", "R007", "R041", "R096"]) {
      const menu = await getMenu(id, centre("Pune"), eater);
      for (const d of menu!.dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.jain_friendly).toBe(true);
        expect(d.allergens).not.toContain("gluten");
      }
      expect(menu!.dishes.length + menu!.hidden_for_your_profile.count).toBe(25);
    }
  });
});
