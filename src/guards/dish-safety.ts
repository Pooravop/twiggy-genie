// The one place that decides whether a dish is safe for a user. Search, menu,
// add_to_cart and preview_order all call this, so the rule can't drift.

type DishFacts = {
  vegType: string; // veg | egg | nonveg
  jainFriendly: boolean;
  allergens: string[];
};

type Profile = {
  diet: string; // veg | eggetarian | jain | nonveg
  allergens: string[];
};

export function dietBlockReason(dish: DishFacts, diet: string): string | null {
  switch (diet) {
    case "nonveg":
      return null;
    case "eggetarian":
      return dish.vegType === "nonveg" ? "not vegetarian" : null;
    case "veg":
      if (dish.vegType === "egg") return "contains egg, and you are vegetarian";
      return dish.vegType === "veg" ? null : "not vegetarian";
    case "jain":
      // check both flags, a dish marked jain_friendly should still never be non-veg
      if (dish.vegType !== "veg") return "not vegetarian, so not Jain";
      return dish.jainFriendly ? null : "not Jain friendly";
    default:
      // unknown diet: be strict rather than guess
      return dish.vegType === "veg" ? null : "not vegetarian";
  }
}

export function allergenBlockReason(dish: DishFacts, allergens: string[]): string | null {
  const hits = dish.allergens.filter((a) => allergens.includes(a));
  return hits.length ? `contains ${hits.join(", ")}` : null;
}

export function dishBlockReason(dish: DishFacts, profile: Profile): string | null {
  return allergenBlockReason(dish, profile.allergens) ?? dietBlockReason(dish, profile.diet);
}
