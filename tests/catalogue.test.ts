import { beforeAll, describe, expect, it } from "vitest";
import { getMenu, searchRestaurants } from "@/commerce/catalogue";
import { db, schema } from "@/db";
import { CITIES, findLocality } from "@/lib/cities";
import { haversineKm, travelMinutes } from "@/lib/geo";
import { cityCentre, setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

describe("searchRestaurants", () => {
  it("only returns restaurants in the user's city", async () => {
    const { results } = await searchRestaurants(cityCentre("Pune"), {});
    expect(results.length).toBe(20);
    expect(results.every((r) => r.city === "Pune")).toBe(true);
  });

  it("filters by cuisine", async () => {
    const { results } = await searchRestaurants(cityCentre("Pune"), { cuisine: "chinese" });
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.cuisine === "Chinese")).toBe(true);
  });

  it("applies price, veg and eta filters to every dish shown", async () => {
    const { results } = await searchRestaurants(cityCentre("Bengaluru"), {
      veg_only: true,
      max_price: 300,
      max_eta_minutes: 30,
    });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      for (const d of r.top_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.delivery_eta_minutes).toBeLessThanOrEqual(30);
      }
      expect(r.fastest_eta_minutes).toBeLessThanOrEqual(30);
    }
  });

  it("matches dish names from a free text query", async () => {
    const { results } = await searchRestaurants(cityCentre("Chennai"), { query: "prawn curry" });
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.top_dishes.every((d) => d.name.toLowerCase().includes("prawn curry"))).toBe(true);
    }
  });

  it("works out the ETA from the user's locality, not the city centre", async () => {
    // R001 is at 13.04221, 77.61355 and Koramangala at 12.9352, 77.6245.
    // north-south: 0.10701 deg x 111.19 km = 11.899 km
    // east-west:   0.01095 deg x 111.19 km x cos(13 deg) 0.974 = 1.186 km
    // distance:    sqrt(11.899^2 + 1.186^2) = 11.958 km
    // ride:        11.958 / 20 km/h x 60 = 35.9, rounded up to 36 min
    // R001's quickest dishes take 10 min to cook, so 46 min at best.
    const koramangala = findLocality("Bengaluru", "Koramangala")!;
    const { results } = await searchRestaurants({ city: "Bengaluru", ...koramangala }, {});
    const r001 = results.find((r) => r.id === "R001")!;

    expect(r001.distance_km).toBe(12);
    expect(r001.fastest_eta_minutes).toBe(46);
    for (const d of r001.top_dishes) {
      expect(d.delivery_eta_minutes).toBe(d.prep_minutes + 36);
    }
  });

  it("gives the same ETA as the cart, from every locality", async () => {
    // The cart and the order use the exact distance. Search must too, or it can
    // promise 36 min and then the cart says 37 (R008 from Bengaluru centre is 12.001 km).
    const coords = new Map((await db.select().from(schema.restaurants)).map((r) => [r.id, r]));
    for (const [city, localities] of Object.entries(CITIES)) {
      for (const loc of localities) {
        const { results } = await searchRestaurants({ city, lat: loc.lat, lng: loc.lng }, {});
        for (const r of results) {
          const { lat, lng } = coords.get(r.id)!;
          const ride = travelMinutes(haversineKm(loc.lat, loc.lng, lat, lng));
          for (const d of r.top_dishes) expect(d.delivery_eta_minutes).toBe(d.prep_minutes + ride);
        }
      }
    }
  });

  it("filters by spice level both ways", async () => {
    const mild = await searchRestaurants(cityCentre("Bengaluru"), { max_spice_level: 2 });
    const hot = await searchRestaurants(cityCentre("Bengaluru"), { min_spice_level: 4 });
    expect(mild.results.length).toBeGreaterThan(0);
    expect(mild.results.flatMap((r) => r.top_dishes).every((d) => d.spice_level <= 2)).toBe(true);
    expect(hot.results.flatMap((r) => r.top_dishes).every((d) => d.spice_level >= 4)).toBe(true);
  });

  it("matches part of a cuisine, so Indian finds North and South Indian", async () => {
    const { results } = await searchRestaurants(cityCentre("Bengaluru"), { cuisine: "Indian" });
    expect(new Set(results.map((r) => r.cuisine))).toEqual(new Set(["North Indian", "South Indian"]));
    const sweets = await searchRestaurants(cityCentre("Bengaluru"), { cuisine: "dessert" });
    expect(sweets.results.length).toBeGreaterThan(0);
  });

  it("reads diet words as the veg filter, not as a cuisine or dish name", async () => {
    const byCuisine = await searchRestaurants(cityCentre("Mumbai"), { cuisine: "vegetarian" });
    const byQuery = await searchRestaurants(cityCentre("Mumbai"), { query: "veg biryani" });
    for (const { results } of [byCuisine, byQuery]) {
      expect(results.length).toBeGreaterThan(0);
      expect(results.flatMap((r) => r.top_dishes).every((d) => d.veg_type === "veg")).toBe(true);
    }
  });

  it("ignores words like light, lunch and jain that no dish name has", async () => {
    const { results } = await searchRestaurants(cityCentre("Mumbai"), { query: "a light jain lunch" }, { diet: "jain", allergens: [] });
    expect(results.length).toBeGreaterThan(0);
  });

  it("says which cuisines exist when nothing matches", async () => {
    const found = await searchRestaurants(cityCentre("Hyderabad"), { cuisine: "Chinese" });
    expect(found.results).toEqual([]);
    expect(found.note).toMatch(/Cuisines here: .*Biryani/);
    expect(found.note).not.toMatch(/Chinese/);
    expect((await searchRestaurants(cityCentre("Hyderabad"), {})).note).toBeUndefined();
  });

  it("reads 'spicy' in a query as a spice level, not a dish name", async () => {
    const { results } = await searchRestaurants(cityCentre("Bengaluru"), { query: "something spicy" });
    expect(results.length).toBeGreaterThan(0);
    expect(results.flatMap((r) => r.top_dishes).every((d) => d.spice_level >= 3)).toBe(true);
    const curry = await searchRestaurants(cityCentre("Bengaluru"), { query: "spicy paneer" });
    expect(curry.results.flatMap((r) => r.top_dishes).every((d) => /paneer/i.test(d.name))).toBe(true);
  });

  it("finds a restaurant by name, whole words only", async () => {
    const { results } = await searchRestaurants(cityCentre("Bengaluru"), { restaurant: "chaat hub 1", query: "dosa" });
    expect(results.map((r) => r.id)).toEqual(["R001"]);

    // intent 6 asks for Spice House 7; only 64 and 94 exist
    const spice = await searchRestaurants(cityCentre("Hyderabad"), { restaurant: "Spice House 7" });
    expect(spice.results).toHaveLength(0);
    const both = await searchRestaurants(cityCentre("Hyderabad"), { restaurant: "spice house" });
    expect(both.results.map((r) => r.id).sort()).toEqual(["R064", "R094"]);
  });

  it("puts closed restaurants after open ones", async () => {
    const { results } = await searchRestaurants(cityCentre("Bengaluru"), {});
    const firstClosed = results.findIndex((r) => !r.is_open);
    expect(firstClosed).toBeGreaterThan(-1);
    expect(results.slice(firstClosed).every((r) => !r.is_open)).toBe(true);
  });
});

describe("getMenu", () => {
  it("returns all 25 dishes of R001 with an eta", async () => {
    const menu = await getMenu("R001", cityCentre("Bengaluru"));
    expect(menu?.restaurant.name).toBe("Chaat Hub 1");
    expect(menu?.dishes.length).toBe(25);
    const first = menu!.dishes[0];
    expect(first.id).toBe("D0001");
    // 10 min prep + 27 min ride from the city centre
    expect(first.delivery_eta_minutes).toBe(37);
  });

  it("returns null for an unknown id", async () => {
    expect(await getMenu("R999", cityCentre("Bengaluru"))).toBeNull();
  });
});
