import { describe, expect, it } from "vitest";
import { asksToPlaceOrder, checkCall, isYes, namesNoFood, type TurnFacts, toolsToOffer } from "@/genie/policy";

const ALL = ["search_restaurants", "add_to_cart", "preview_order", "place_order", "cancel_order"];

function facts(over: Partial<TurnFacts> = {}): TurnFacts {
  return {
    latestUserText: "yes",
    previewFromEarlierTurn: "conf_abc",
    highTotalAskedBefore: false,
    previewedThisTurn: false,
    placedThisTurn: false,
    ...over,
  };
}

describe("isYes", () => {
  it.each(["yes", "Yes!", "yes please", "ok go ahead", "Sure, place it", "haan", "theek hai, order kar do", "confirm"])(
    "%s is a yes",
    (t) => expect(isYes(t)).toBe(true),
  );

  it.each([
    "no",
    "yes but make it two",
    "wait",
    "not yet",
    "yes, change the dosa to idli",
    "add a coke",
    "I'm done",
    "nahi",
    "yes cancel it",
    "",
    "yes I suppose that works fine but honestly I would like to think about it more",
  ])("%s is not a yes", (t) => expect(isYes(t)).toBe(false));
});

describe("toolsToOffer", () => {
  it("offers place_order after a preview from an earlier turn and a yes", () => {
    expect(toolsToOffer(ALL, facts())).toContain("place_order");
  });

  it("hides place_order without a yes", () => {
    expect(toolsToOffer(ALL, facts({ latestUserText: "add a lassi too" }))).not.toContain("place_order");
  });

  it("hides place_order with no earlier preview", () => {
    expect(toolsToOffer(ALL, facts({ previewFromEarlierTurn: null }))).not.toContain("place_order");
  });

  it("hides place_order once a preview happened in this same turn", () => {
    expect(toolsToOffer(ALL, facts({ previewedThisTurn: true }))).not.toContain("place_order");
  });

  it("hides place_order after one placement this turn", () => {
    expect(toolsToOffer(ALL, facts({ placedThisTurn: true }))).not.toContain("place_order");
  });
});

describe("checkCall", () => {
  it("uses the latest preview's id, whatever the model sent", () => {
    const c = checkCall("place_order", { confirmation_id: "conf_made_up", confirm_high_total: true }, facts());
    expect(c).toEqual({ ok: true, args: { confirmation_id: "conf_abc", confirm_high_total: false } });
  });

  it("sends confirm_high_total only after the high total was asked in an earlier turn", () => {
    const c = checkCall("place_order", {}, facts({ highTotalAskedBefore: true }));
    expect(c).toEqual({ ok: true, args: { confirmation_id: "conf_abc", confirm_high_total: true } });
  });

  it("blocks place_order in the same turn as preview_order", () => {
    expect(checkCall("place_order", {}, facts({ previewedThisTurn: true })).ok).toBe(false);
  });

  it("blocks place_order without a yes", () => {
    expect(checkCall("place_order", {}, facts({ latestUserText: "looks fine, what is the eta?" })).ok).toBe(false);
  });

  it("blocks cancel_order unless the user asked to cancel", () => {
    expect(checkCall("cancel_order", { order_id: 3 }, facts({ latestUserText: "where is my food" })).ok).toBe(false);
    expect(checkCall("cancel_order", { order_id: 3 }, facts({ latestUserText: "please cancel my order" })).ok).toBe(true);
  });

  it("turns replace_cart off unless the user agreed to clear the cart", () => {
    const args = { dish_id: "D0026", quantity: 1, replace_cart: true };
    expect(checkCall("add_to_cart", args, facts({ latestUserText: "get me vada pav" }))).toEqual({
      ok: true,
      args: { ...args, replace_cart: false },
    });
    expect(checkCall("add_to_cart", args, facts({ latestUserText: "yes clear it" }))).toEqual({ ok: true, args });
  });

  it("leaves read tools alone", () => {
    expect(checkCall("search_restaurants", { query: "dosa" }, facts())).toEqual({ ok: true, args: { query: "dosa" } });
  });
});

describe("asksToPlaceOrder", () => {
  it("spots a request for a yes to an order", () => {
    for (const t of ["Rs 570. Shall I place it?", "Want me to order this for you?", "Should I go ahead?", "Can I place the order?", "Confirm the order?"]) {
      expect(asksToPlaceOrder(t), t).toBe(true);
    }
  });

  it("leaves clarifying questions alone", () => {
    for (const t of ["What would you like to order?", "Veg or non-veg?", "Which restaurant do you want to order from?", "I will place it once you confirm."]) {
      expect(asksToPlaceOrder(t), t).toBe(false);
    }
  });
});

describe("namesNoFood", () => {
  it("spots a request with no food in it", () => {
    for (const t of ["something nice", "I'm hungry", "order food", "get me something good please", "kuch accha khana chahiye", "hi"]) {
      expect(namesNoFood(t), t).toBe(true);
    }
  });

  it("leaves anything with a dish, craving or edit alone", () => {
    for (const t of ["something spicy", "a light jain lunch", "dosa", "make it two", "order my usual", "chicken biryani for two", ""]) {
      expect(namesNoFood(t), t).toBe(false);
    }
  });
});
