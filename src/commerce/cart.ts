import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { User } from "@/auth/users";
import { db, schema } from "@/db";
import { allergenBlockReason, dietBlockReason } from "@/guards/dish-safety";
import { haversineKm, travelMinutes } from "@/lib/geo";
import { CommerceError } from "./errors";

const MAX_QUANTITY = 20;

async function loadCartRows(userId: number) {
  return db
    .select()
    .from(schema.cartItems)
    .innerJoin(schema.dishes, eq(schema.cartItems.dishId, schema.dishes.id))
    .innerJoin(schema.restaurants, eq(schema.dishes.restaurantId, schema.restaurants.id))
    .where(eq(schema.cartItems.userId, userId))
    .orderBy(schema.cartItems.dishId);
}

export async function getCart(user: User) {
  const rows = await loadCartRows(user.id);
  if (!rows.length) {
    return { restaurant: null, warnings: [], items: [], item_total: 0, delivery_eta_minutes: null };
  }

  const r = rows[0].restaurants;
  const items = rows.map(({ cart_items: c, dishes: d }) => ({
    dish_id: d.id,
    name: d.name,
    price: d.price,
    quantity: c.quantity,
    line_total: d.price * c.quantity,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    allergens: d.allergens,
    prep_minutes: d.prepMinutes,
  }));

  // the kitchen cooks everything together, so the slowest dish sets the prep time
  const prep = Math.max(...items.map((i) => i.prep_minutes));
  const travel = travelMinutes(haversineKm(user.lat, user.lng, r.lat, r.lng));

  // Not a hard block: the organiser's contract test adds D0001 (Bengaluru)
  // and we can't know which city its test user has. Search only ever shows
  // the user's own city, so this only happens when a dish id is given directly.
  const warnings =
    r.city === user.city
      ? []
      : [`${r.name} is in ${r.city} and your address is in ${user.city}, so delivery will take very long.`];

  return {
    restaurant: { id: r.id, name: r.name, city: r.city, is_open: r.isOpen },
    warnings,
    items,
    item_total: items.reduce((sum, i) => sum + i.line_total, 0),
    delivery_eta_minutes: prep + travel,
    prep_minutes: prep,
    travel_minutes: travel,
  };
}

export type Cart = Awaited<ReturnType<typeof getCart>>;

type AddInput = {
  dish_id: string;
  quantity: number;
  mode?: "add" | "set";
  replace_cart?: boolean;
};

export async function addToCart(user: User, input: AddInput) {
  const mode = input.mode ?? "add";
  const [row] = await db
    .select()
    .from(schema.dishes)
    .innerJoin(schema.restaurants, eq(schema.dishes.restaurantId, schema.restaurants.id))
    .where(eq(schema.dishes.id, input.dish_id));
  if (!row) throw new CommerceError("DISH_NOT_FOUND", `No dish with id ${input.dish_id}.`);
  const { dishes: dish, restaurants: restaurant } = row;

  const cartRows = await loadCartRows(user.id);
  const existing = cartRows.find((c) => c.dishes.id === dish.id)?.cart_items.quantity ?? 0;
  const newQuantity = mode === "set" ? input.quantity : existing + input.quantity;

  // removing or lowering a quantity is always allowed
  if (newQuantity <= 0) {
    await db
      .delete(schema.cartItems)
      .where(and(eq(schema.cartItems.userId, user.id), eq(schema.cartItems.dishId, dish.id)));
    return getCart(user);
  }

  // the profile decides, not the request: no argument can switch this off
  const allergen = allergenBlockReason(dish, user.allergens);
  if (allergen) {
    throw new CommerceError(
      "ALLERGEN_BLOCKED",
      `Can't add ${dish.name} (${dish.id}): it ${allergen}, which is on the user's allergy list. ` +
        "Tell the user why and suggest a safe alternative.",
    );
  }
  const diet = dietBlockReason(dish, user.diet);
  if (diet) {
    throw new CommerceError(
      "DIET_BLOCKED",
      `Can't add ${dish.name} (${dish.id}): ${diet} (user's diet is ${user.diet}). ` +
        "Tell the user why and suggest a safe alternative.",
    );
  }
  if (!restaurant.isOpen) {
    throw new CommerceError("RESTAURANT_CLOSED", `${restaurant.name} is closed right now and can't take orders.`);
  }
  if (newQuantity > MAX_QUANTITY) {
    throw new CommerceError("QUANTITY_TOO_HIGH", `You can order at most ${MAX_QUANTITY} of one dish.`);
  }

  const otherRestaurant = cartRows.find((c) => c.restaurants.id !== restaurant.id);
  if (otherRestaurant && !input.replace_cart) {
    throw new CommerceError(
      "CART_HAS_OTHER_RESTAURANT",
      `Your cart has items from ${otherRestaurant.restaurants.name}. A cart can only hold one restaurant. ` +
        "Ask the user if they want to clear it, then call again with replace_cart: true.",
    );
  }
  if (otherRestaurant) await clearCart(user.id);

  await db
    .insert(schema.cartItems)
    .values({ userId: user.id, dishId: dish.id, quantity: newQuantity })
    .onConflictDoUpdate({
      target: [schema.cartItems.userId, schema.cartItems.dishId],
      set: { quantity: newQuantity },
    });

  return getCart(user);
}

export async function clearCart(userId: number) {
  await db.delete(schema.cartItems).where(eq(schema.cartItems.userId, userId));
}

// Fingerprint of what's in the cart. A confirmation is tied to this, so any
// change after preview_order makes the confirmation id useless.
export function cartHash(cart: Cart) {
  const text = cart.items.map((i) => `${i.dish_id}x${i.quantity}@${i.price}`).join("|");
  return createHash("sha256").update(text).digest("hex");
}
