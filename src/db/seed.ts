import { sql } from "drizzle-orm";
import restaurantsJson from "../../data/restaurants.json";
import dishesJson from "../../data/dishes.json";
import { db, schema } from "./index";

// Loads the dataset as is. Ids stay the same because the organiser's tests
// call get_menu on R001 and add_to_cart with D0001.
export async function seedCatalogue() {
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.restaurants);
  if (count > 0) return { skipped: true, restaurants: count, dishes: 0 };

  await db.insert(schema.restaurants).values(
    restaurantsJson.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    })),
  );

  const rows = dishesJson.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));
  // insert in chunks so one statement doesn't get too big
  for (let i = 0; i < rows.length; i += 500) {
    await db.insert(schema.dishes).values(rows.slice(i, i + 500));
  }

  return { skipped: false, restaurants: restaurantsJson.length, dishes: rows.length };
}
