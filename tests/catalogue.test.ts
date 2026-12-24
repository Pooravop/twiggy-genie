import { beforeAll, describe, expect, it } from "vitest";
import { getMenu, searchRestaurants } from "@/commerce/catalogue";
import { findLocality } from "@/lib/cities";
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
