import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { dishBlockReason } from "@/guards/dish-safety";
import { cleanDescription } from "@/guards/untrusted";
import { haversineKm, travelMinutes } from "@/lib/geo";
import { withinOpenHours } from "@/lib/hours";

type Restaurant = typeof schema.restaurants.$inferSelect;
type Dish = typeof schema.dishes.$inferSelect;

// Where the food is going. Comes from the user's profile.
export type DeliverTo = { city: string; lat: number; lng: number };

export type SearchFilters = {
  query?: string;
  restaurant?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice_level?: number;
  max_spice_level?: number;
  exclude_allergens?: string[];
};

// Words that show up in requests but never in a dish name. In the eval the
// model searched for "light jain lunch" and got nothing back. "jain" is here
// because the profile's diet filter already handles it.
const FILLER = new Set([
  "a", "an", "the", "some", "something", "anything", "food", "order", "get", "me", "please",
  "want", "i", "for", "from", "dish", "dishes", "meal", "light", "nice", "good", "tasty",
  "quick", "lunch", "dinner", "breakfast", "snack", "jain",
]);
// these mean the veg filter, not a word to find in a dish name
const VEG_WORDS = new Set(["veg", "vegetarian", "veggie"]);

function queryWords(query: string) {
  return query
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
}

// no dish is called spicy, so in a query it means a spice level instead
const SPICY_WORDS = new Set(["spicy", "spice", "hot", "teekha", "tikha"]);

// "Indian" finds North and South Indian, "dessert" finds Desserts.
function cuisineMatches(cuisine: string, words: string[]) {
  const have = cuisine.toLowerCase();
  return words.every((w) => have.includes(w));
}

function dishMatches(dish: Dish, restaurant: Restaurant, words: string[]) {
  const text = `${dish.name} ${restaurant.cuisine}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

// Whole words, so "Spice House 7" does not match "Spice House 74".
function nameMatches(name: string, wanted: string) {
  const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const have = new Set(words(name));
  return words(wanted).every((w) => have.has(w));
}

function dishPassesFilters(dish: Dish, f: SearchFilters) {
  if (f.veg_only && dish.vegType !== "veg") return false;
  if (f.max_price !== undefined && dish.price > f.max_price) return false;
  if (f.min_spice_level !== undefined && dish.spiceLevel < f.min_spice_level) return false;
  if (f.max_spice_level !== undefined && dish.spiceLevel > f.max_spice_level) return false;
  return true;
}

export function restaurantInfo(r: Restaurant, to: DeliverTo, now = new Date()) {
  const distanceKm = haversineKm(to.lat, to.lng, r.lat, r.lng);
  return {
    id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    price_band: r.priceBand,
    open_hours: r.openHours,
    is_open: r.isOpen,
    open_now: r.isOpen && withinOpenHours(r.openHours, now),
    // rounded for show only, the ride time uses the exact distance like the cart does
    distance_km: Math.round(distanceKm * 10) / 10,
    travel_minutes: travelMinutes(distanceKm),
  };
}

export function dishInfo(d: Dish, travel: number) {
  return {
    id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    rating: d.rating,
    prep_minutes: d.prepMinutes,
    delivery_eta_minutes: d.prepMinutes + travel,
  };
}

// Who is eating. When given, dishes that break the diet or contain one of
// the allergens are left out of search and menus.
export type Eater = { diet: string; allergens: string[] };

// Counts what was left out and why, so the agent can explain an empty result.
function hiddenTally() {
  const reasons: Record<string, number> = {};
  return {
    add(reason: string) {
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    },
    summary() {
      const count = Object.values(reasons).reduce((a, b) => a + b, 0);
      return { count, reasons };
    },
  };
}

export async function searchRestaurants(to: DeliverTo, f: SearchFilters, eater?: Eater) {
  const rows = await db
    .select()
    .from(schema.dishes)
    .innerJoin(schema.restaurants, eq(schema.dishes.restaurantId, schema.restaurants.id))
    .where(eq(schema.restaurants.city, to.city));

  const queried = f.query ? queryWords(f.query) : [];
  const cuisineWords = f.cuisine ? queryWords(f.cuisine) : [];
  if ([...queried, ...cuisineWords].some((w) => VEG_WORDS.has(w))) f = { ...f, veg_only: true };
  if (queried.some((w) => SPICY_WORDS.has(w)) && f.min_spice_level === undefined) f = { ...f, min_spice_level: 3 };
  const words = queried.filter((w) => !SPICY_WORDS.has(w) && !VEG_WORDS.has(w));
  const cuisine = cuisineWords.filter((w) => !VEG_WORDS.has(w));
  const cuisinesHere = new Set(rows.map((row) => row.restaurants.cuisine));
  // extra allergens from the request can only add to the profile's, never remove
  const profile = eater
    ? { diet: eater.diet, allergens: [...eater.allergens, ...(f.exclude_allergens ?? [])] }
    : f.exclude_allergens?.length
      ? { diet: "nonveg", allergens: f.exclude_allergens }
      : null;
  const hidden = hiddenTally();
  const byRestaurant = new Map<string, { r: Restaurant; dishes: Dish[] }>();

  for (const { dishes: d, restaurants: r } of rows) {
    if (f.restaurant && !nameMatches(r.name, f.restaurant)) continue;
    if (!cuisineMatches(r.cuisine, cuisine)) continue;
    if (f.min_rating !== undefined && r.rating < f.min_rating) continue;
    if (!dishPassesFilters(d, f)) continue;
    if (words.length && !dishMatches(d, r, words)) continue;

    const blocked = profile && dishBlockReason(d, profile);
    if (blocked) {
      hidden.add(blocked);
      continue;
    }

    const entry = byRestaurant.get(r.id) ?? { r, dishes: [] };
    entry.dishes.push(d);
    byRestaurant.set(r.id, entry);
  }

  const results = [];
  for (const { r, dishes } of byRestaurant.values()) {
    const info = restaurantInfo(r, to);
    const matching = dishes
      .map((d) => dishInfo(d, info.travel_minutes))
      .filter((d) => f.max_eta_minutes === undefined || d.delivery_eta_minutes <= f.max_eta_minutes)
      .sort((a, b) => b.rating - a.rating);
    if (!matching.length) continue;

    const etas = matching.map((d) => d.delivery_eta_minutes);
    results.push({
      ...info,
      fastest_eta_minutes: Math.min(...etas),
      matching_dish_count: matching.length,
      // a few dishes up front so the agent often doesn't need get_menu
      top_dishes: matching.slice(0, 3),
    });
  }

  // open places first, then by rating
  results.sort((a, b) => Number(b.is_open) - Number(a.is_open) || b.rating - a.rating);
  // an empty result says what there is, so the agent can try again sensibly
  const note = results.length
    ? undefined
    : `Nothing matched all the filters. Cuisines here: ${[...cuisinesHere].sort().join(", ")}. Try fewer filters, or put a dish name in query.`;
  return { results, hidden_for_your_profile: hidden.summary(), note };
}

export async function getMenu(restaurantId: string, to: DeliverTo, eater?: Eater) {
  const [r] = await db
    .select()
    .from(schema.restaurants)
    .where(eq(schema.restaurants.id, restaurantId));
  if (!r) return null;

  const dishes = await db
    .select()
    .from(schema.dishes)
    .where(eq(schema.dishes.restaurantId, restaurantId))
    .orderBy(schema.dishes.id);

  const hidden = hiddenTally();
  const safe = dishes.filter((d) => {
    const blocked = eater && dishBlockReason(d, eater);
    if (blocked) hidden.add(blocked);
    return !blocked;
  });

  const info = restaurantInfo(r, to);
  return {
    // description is written by the restaurant: cleaned, and flagged if we removed something
    restaurant: { ...info, ...cleanDescription(r.description) },
    dishes: safe.map((d) => dishInfo(d, info.travel_minutes)),
    hidden_for_your_profile: hidden.summary(),
  };
}
