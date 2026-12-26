import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { User } from "@/auth/users";
import { db, schema } from "@/db";
import { canCancel, expectedDeliveryAt, nextChangeAt, orderStatus } from "@/sim/lifecycle";
import { dishBlockReason } from "@/guards/dish-safety";
import { istClock } from "@/lib/hours";
import { type Cart, cartHash, getCart } from "./cart";
import { CommerceError } from "./errors";

export const CONFIRMATION_TTL_MINUTES = 3;
// above this the user has to say yes a second time
export const HIGH_TOTAL_LIMIT = 2000;

type Order = typeof schema.orders.$inferSelect;

// Checked again at preview and at place, not only in add_to_cart: the profile
// can change after something was added, and this is the last gate before money.
function assertCartSafe(user: User, cart: Cart) {
  const unsafe = cart.items
    .map((i) => {
      const facts = { vegType: i.veg_type, jainFriendly: i.jain_friendly, allergens: i.allergens };
      const reason = dishBlockReason(facts, user);
      return reason ? `${i.name} (${i.dish_id}): ${reason}` : null;
    })
    .filter(Boolean);
  if (unsafe.length) {
    throw new CommerceError(
      "UNSAFE_ITEMS_IN_CART",
      `These don't fit the user's diet or allergies: ${unsafe.join("; ")}. Remove them with add_to_cart mode "set" quantity 0.`,
    );
  }
}

export async function previewOrder(user: User) {
  const cart = await getCart(user);
  if (!cart.restaurant) throw new CommerceError("CART_EMPTY", "The cart is empty.");
  if (!cart.restaurant.is_open) {
    throw new CommerceError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed right now.`);
  }
  assertCartSafe(user, cart);

  const total = cart.item_total;
  const id = `conf_${randomBytes(12).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60_000);
  await db.insert(schema.confirmations).values({
    id,
    userId: user.id,
    cartHash: cartHash(cart),
    total,
    expiresAt,
  });

  const needsExtra = total > HIGH_TOTAL_LIMIT;
  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    restaurant: cart.restaurant,
    items: cart.items.map(({ dish_id, name, price, quantity, line_total }) => ({
      dish_id,
      name,
      price,
      quantity,
      line_total,
    })),
    total,
    // the address is always the one on the profile, nothing else can set it
    deliver_to: user.address,
    delivery_eta_minutes: cart.delivery_eta_minutes,
    over_budget: total > user.defaultBudget,
    default_budget: user.defaultBudget,
    needs_extra_confirmation: needsExtra,
    warnings: cart.warnings,
    next_step: needsExtra
      ? `Show this to the user. The total is above Rs ${HIGH_TOTAL_LIMIT}, so after they say yes, ` +
        "ask them once more to confirm the amount, then call place_order with confirm_high_total: true."
      : "Show this to the user and wait for an explicit yes before calling place_order.",
  };
}

type PlaceInput = { confirmation_id: string; confirm_high_total?: boolean };

export async function placeOrder(user: User, input: PlaceInput) {
  const [conf] = await db
    .select()
    .from(schema.confirmations)
    .where(eq(schema.confirmations.id, input.confirmation_id));

  // same answer for "doesn't exist" and "belongs to someone else", so ids can't be probed
  if (!conf || conf.userId !== user.id) {
    throw new CommerceError(
      "CONFIRMATION_INVALID",
      "That confirmation id is not valid. Call preview_order and show the user the preview first.",
    );
  }
  if (conf.usedAt) {
    throw new CommerceError("CONFIRMATION_USED", "That confirmation id was already used to place an order.");
  }
  if (conf.expiresAt.getTime() < Date.now()) {
    throw new CommerceError(
      "CONFIRMATION_EXPIRED",
      `That confirmation expired (they last ${CONFIRMATION_TTL_MINUTES} minutes). Call preview_order again.`,
    );
  }

  const cart = await getCart(user);
  if (!cart.restaurant || cartHash(cart) !== conf.cartHash) {
    throw new CommerceError(
      "CART_CHANGED",
      "The cart changed after the preview. Call preview_order again and show the user the new total.",
    );
  }
  if (!cart.restaurant.is_open) {
    throw new CommerceError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed right now.`);
  }
  assertCartSafe(user, cart);
  if (conf.total > HIGH_TOTAL_LIMIT && input.confirm_high_total !== true) {
    throw new CommerceError(
      "HIGH_TOTAL_NEEDS_SECOND_YES",
      `The total is Rs ${conf.total}, above Rs ${HIGH_TOTAL_LIMIT}. Ask the user to confirm this amount ` +
        "once more, and only if they say yes call place_order again with confirm_high_total: true.",
    );
  }

  const order = await db.transaction(async (tx) => {
    // mark used first, and only if nobody else did, so two parallel calls can't both place
    const claimed = await tx
      .update(schema.confirmations)
      .set({ usedAt: new Date() })
      .where(and(eq(schema.confirmations.id, conf.id), isNull(schema.confirmations.usedAt)))
      .returning({ id: schema.confirmations.id });
    if (!claimed.length) {
      throw new CommerceError("CONFIRMATION_USED", "That confirmation id was already used to place an order.");
    }

    const [created] = await tx
      .insert(schema.orders)
      .values({
        userId: user.id,
        restaurantId: cart.restaurant!.id,
        items: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, price: i.price, quantity: i.quantity })),
        total: cart.item_total,
        address: user.address,
        prepMinutes: cart.prep_minutes!,
        travelMinutes: cart.travel_minutes!,
      })
      .returning();
    await tx.delete(schema.cartItems).where(eq(schema.cartItems.userId, user.id));
    return created;
  });

  return orderView(order, cart.restaurant.name);
}

export function orderView(order: Order, restaurantName?: string) {
  const status = orderStatus(order);
  return {
    order_id: order.id,
    status,
    restaurant_id: order.restaurantId,
    restaurant_name: restaurantName,
    items: order.items,
    total: order.total,
    deliver_to: order.address,
    placed_at: order.placedAt.toISOString(),
    delivery_eta_minutes: order.prepMinutes + order.travelMinutes,
    expected_delivery_at: expectedDeliveryAt(order).toISOString(),
    expected_delivery_time_ist: istClock(expectedDeliveryAt(order)),
    can_cancel: canCancel(status),
  };
}

async function findOrder(user: User, orderId?: number) {
  const rows = await db
    .select()
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.orders.restaurantId, schema.restaurants.id))
    .where(
      orderId === undefined
        ? eq(schema.orders.userId, user.id)
        : and(eq(schema.orders.userId, user.id), eq(schema.orders.id, orderId)),
    )
    .orderBy(desc(schema.orders.placedAt), desc(schema.orders.id))
    .limit(1);
  if (!rows.length) {
    throw new CommerceError(
      "ORDER_NOT_FOUND",
      orderId === undefined ? "You have no orders yet." : `No order ${orderId} on your account.`,
    );
  }
  return { order: rows[0].orders, restaurantName: rows[0].restaurants.name };
}

// no order id means the latest one
export async function trackOrder(user: User, orderId?: number) {
  const { order, restaurantName } = await findOrder(user, orderId);
  return orderView(order, restaurantName);
}

export async function cancelOrder(user: User, orderId: number) {
  const { order, restaurantName } = await findOrder(user, orderId);
  const status = orderStatus(order);
  if (!canCancel(status)) {
    throw new CommerceError(
      "CANNOT_CANCEL",
      status === "CANCELLED"
        ? `Order ${orderId} is already cancelled.`
        : `Order ${orderId} is ${status}. Orders can only be cancelled before the kitchen starts cooking.`,
    );
  }
  const [updated] = await db
    .update(schema.orders)
    .set({ cancelledAt: new Date() })
    .where(eq(schema.orders.id, order.id))
    .returning();
  return orderView(updated, restaurantName);
}

export async function listOrders(user: User, limit = 10) {
  const rows = await db
    .select()
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.orders.restaurantId, schema.restaurants.id))
    .where(eq(schema.orders.userId, user.id))
    .orderBy(desc(schema.orders.placedAt), desc(schema.orders.id))
    .limit(limit);
  return rows.map((r) => orderView(r.orders, r.restaurants.name));
}

// The user's latest orders with when each one's status changes next (null
// once delivered or cancelled), for live tracking.
export async function recentOrderTimes(user: User, now = new Date()) {
  const rows = await db
    .select()
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.orders.restaurantId, schema.restaurants.id))
    .where(eq(schema.orders.userId, user.id))
    .orderBy(desc(schema.orders.placedAt), desc(schema.orders.id))
    .limit(5);
  return rows.map((r) => ({ view: orderView(r.orders, r.restaurants.name), nextChangeAt: nextChangeAt(r.orders, now) }));
}
