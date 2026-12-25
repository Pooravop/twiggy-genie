import { describe, expect, it } from "vitest";
import { compactResult, smallerSearch } from "@/genie/compact";

describe("compactResult", () => {
  it("drops fields the model does not need from search results", () => {
    const full = JSON.stringify({
      results: [{ id: "R1", city: "Pune", distance_km: 2.1, open_now: true, top_dishes: [{ id: "D1", price: 200, prep_minutes: 10, delivery_eta_minutes: 25 }] }],
    });
    expect(JSON.parse(compactResult("search_restaurants", full))).toEqual({
      results: [{ id: "R1", open_now: true, top_dishes: [{ id: "D1", price: 200, delivery_eta_minutes: 25 }] }],
    });
  });

  it("leaves other tools and plain text refusals alone", () => {
    const preview = JSON.stringify({ confirmation_id: "c1", city: "Pune" });
    expect(compactResult("preview_order", preview)).toBe(preview);
    expect(compactResult("get_menu", "RESTAURANT_NOT_FOUND: no such restaurant")).toBe("RESTAURANT_NOT_FOUND: no such restaurant");
  });
});

describe("smallerSearch", () => {
  it("asks for five results unless the model set a limit", () => {
    expect(smallerSearch("search_restaurants", { query: "dosa" })).toEqual({ query: "dosa", limit: 5 });
    expect(smallerSearch("search_restaurants", { limit: 10 })).toEqual({ limit: 10 });
    expect(smallerSearch("get_menu", { restaurant_id: "R001" })).toEqual({ restaurant_id: "R001" });
  });
});
