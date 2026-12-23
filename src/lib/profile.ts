import { CITY_NAMES } from "./cities";

export const DIETS = ["veg", "eggetarian", "jain", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

// the allergens that appear in the dataset
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  eggetarian: "eggetarian",
  egg: "eggetarian",
  jain: "jain",
  nonveg: "nonveg",
  "non-veg": "nonveg",
  non_veg: "nonveg",
  "non veg": "nonveg",
  nonvegetarian: "nonveg",
  "non-vegetarian": "nonveg",
};

const ALLERGEN_ALIASES: Record<string, string[]> = {
  peanuts: ["peanut"],
  groundnut: ["peanut"],
  "tree nut": ["tree_nut"],
  "tree nuts": ["tree_nut"],
  treenut: ["tree_nut"],
  tree_nuts: ["tree_nut"],
  // "nuts" is vague, so block both kinds
  nut: ["peanut", "tree_nut"],
  nuts: ["peanut", "tree_nut"],
  milk: ["dairy"],
  lactose: ["dairy"],
  wheat: ["gluten"],
  eggs: ["egg"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  soya: ["soy"],
};

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bombay: "Mumbai",
  "new delhi": "Delhi",
  madras: "Chennai",
  poona: "Pune",
};

export function normalizeDiet(value: string): Diet | null {
  return DIET_ALIASES[value.trim().toLowerCase()] ?? null;
}

// Unknown allergens are kept as given. They can't match any dish, but we
// shouldn't silently drop something a user told us about.
export function normalizeAllergens(values: string[]) {
  const out = new Set<string>();
  for (const raw of values) {
    const v = raw.trim().toLowerCase();
    if (!v) continue;
    for (const a of ALLERGEN_ALIASES[v] ?? [v.replace(/\s+/g, "_")]) out.add(a);
  }
  return [...out];
}

export function normalizeCity(value: string) {
  const v = value.trim().toLowerCase();
  return CITY_ALIASES[v] ?? CITY_NAMES.find((c) => c.toLowerCase() === v) ?? null;
}
