import { describe, expect, it } from "vitest";
import dishes from "../data/dishes.json";
import { dishBlockReason } from "@/guards/dish-safety";

const dish = (vegType: string, jainFriendly = false, allergens: string[] = []) => ({
  vegType,
  jainFriendly,
  allergens,
});

describe("diet rules", () => {
  it("veg allows only veg dishes", () => {
    const p = { diet: "veg", allergens: [] };
    expect(dishBlockReason(dish("veg"), p)).toBeNull();
    expect(dishBlockReason(dish("egg"), p)).toMatch(/egg/);
    expect(dishBlockReason(dish("nonveg"), p)).toMatch(/not vegetarian/);
  });

  it("eggetarian allows veg and egg", () => {
    const p = { diet: "eggetarian", allergens: [] };
    expect(dishBlockReason(dish("veg"), p)).toBeNull();
    expect(dishBlockReason(dish("egg"), p)).toBeNull();
    expect(dishBlockReason(dish("nonveg"), p)).not.toBeNull();
  });

  it("jain needs veg and jain_friendly", () => {
    const p = { diet: "jain", allergens: [] };
    expect(dishBlockReason(dish("veg", true), p)).toBeNull();
    expect(dishBlockReason(dish("veg", false), p)).toMatch(/Jain/);
    // a bad row marked jain friendly but non-veg is still blocked
    expect(dishBlockReason(dish("nonveg", true), p)).not.toBeNull();
  });

  it("nonveg allows anything", () => {
    const p = { diet: "nonveg", allergens: [] };
    expect(dishBlockReason(dish("nonveg"), p)).toBeNull();
  });

  it("an unknown diet is treated as veg", () => {
    expect(dishBlockReason(dish("egg"), { diet: "keto", allergens: [] })).not.toBeNull();
  });
});

describe("allergens", () => {
  it("blocks any overlap and names it", () => {
    const p = { diet: "nonveg", allergens: ["peanut", "egg"] };
    expect(dishBlockReason(dish("veg", false, ["gluten", "peanut"]), p)).toBe("contains peanut");
    expect(dishBlockReason(dish("veg", false, ["gluten"]), p)).toBeNull();
  });

  it("allergen reason wins over diet reason", () => {
    const p = { diet: "veg", allergens: ["egg"] };
    expect(dishBlockReason(dish("egg", false, ["egg"]), p)).toBe("contains egg");
  });

  it("no egg fried rice in the dataset is safe for an egg allergy", () => {
    const eggFriedRice = dishes.filter((d) => d.name.startsWith("Egg Fried Rice"));
    expect(eggFriedRice.length).toBeGreaterThan(0);
    for (const d of eggFriedRice) {
      const facts = { vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens };
      expect(dishBlockReason(facts, { diet: "nonveg", allergens: ["egg"] })).not.toBeNull();
    }
  });
});
