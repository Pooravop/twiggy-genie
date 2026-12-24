import { beforeAll, describe, expect, it } from "vitest";
import { getMenu, searchRestaurants } from "@/commerce/catalogue";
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
