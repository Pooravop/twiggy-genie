import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/db";

export type UsualDish = {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  times: number;
  last_ordered: Date;
};

const LOOK_BACK_ORDERS = 20;
const SHOW = 3;

// The dishes this user orders most, from their last orders that were not
// cancelled. Ties go to the one ordered more recently.
export async function usualDishes(userId: number): Promise<UsualDish[]> {
  const rows = await db
    .select()
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.orders.restaurantId, schema.restaurants.id))
    .where(and(eq(schema.orders.userId, userId), isNull(schema.orders.cancelledAt)))
    .orderBy(desc(schema.orders.placedAt), desc(schema.orders.id))
    .limit(LOOK_BACK_ORDERS);

  const byDish = new Map<string, UsualDish>();
  for (const { orders: o, restaurants: r } of rows) {
    for (const line of o.items) {
      const seen = byDish.get(line.dish_id);
      if (seen) seen.times++;
      else byDish.set(line.dish_id, { dish_id: line.dish_id, name: line.name, restaurant_id: r.id, restaurant_name: r.name, times: 1, last_ordered: o.placedAt });
    }
  }
  // rows come newest first, so insertion order already breaks ties by recency
  return [...byDish.values()].sort((a, b) => b.times - a.times).slice(0, SHOW);
}

export function describeUsual(dishes: UsualDish[], now = new Date()) {
  if (!dishes.length) return "none yet";
  return dishes
    .map((d) => {
      const days = Math.floor((now.getTime() - d.last_ordered.getTime()) / 86_400_000);
      const when = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
      return `\n- ${d.name} (${d.dish_id}) from ${d.restaurant_name} (${d.restaurant_id}), ordered ${d.times} time${d.times > 1 ? "s" : ""}, last ${when}`;
    })
    .join("");
}
