// Rules Genie follows in code, on top of the checks the tools already do.
// The prompt asks the model to behave; this file makes sure it does.
//
//   place_order     only in a later turn than a successful preview_order,
//                   only if the user's latest message is a clear yes,
//                   at most once per turn, and always with the id of the
//                   latest preview (the one the user actually saw).
//   confirm_high_total
//                   only if the user already said yes once to the shown
//                   preview and Genie asked again, so the second yes is a
//                   separate message.
//   asking for a yes
//                   only with a real preview behind it. A reply that asks
//                   "shall I place it?" with no preview_order gets sent back.
//   no food named   a message with no food in it, that isn't an answer to
//                   Genie's question, gets no tools on the first step, so
//                   Genie has to ask instead of picking something.
//   cancel_order    only if the latest message asks to cancel.
//   replace_cart    only if the user agreed or asked to clear the cart.

const NO_WORDS =
  /\b(no|nope|not|don'?t|dont|wait|hold|stop|change|but|instead|nahi|nahin|mat|ruko|cancel)\b/;
const YES_START =
  /^(yes|yeah|yep|yup|ya|yah|sure|ok|okay|okk?|confirm|confirmed|go ahead|go for it|place it|place the order|place order|order it|do it|sounds good|perfect|haan|han|ha|ji|haan ji|theek hai|thik hai|chalega|kar do|order kar do|order karo)\b/;

export function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A short message that starts with yes and has nothing that takes it back.
// "yes but make it two" is not a yes to the preview.
export function isYes(text: string) {
  const t = normalize(text);
  if (!t || t.split(" ").length > 8) return false;
  return YES_START.test(t) && !NO_WORDS.test(t);
}

// "Shall I place it?", "Want me to order this?", "Confirm the order?", but
// not a clarifying question like "What would you like to order?"
const ASKS_TO_PLACE =
  /\b(place (it|this|that|them|the order|your order|this order)|(shall|should|can) i (place|order|go ahead)|want me to (place|order|go ahead)|confirm (the|your|this) order|go ahead (and|with))\b/;

export function asksToPlaceOrder(text: string) {
  return text.includes("?") && ASKS_TO_PLACE.test(normalize(text));
}

// Words that carry no food in them. A message made only of these ("something
// nice", "I'm hungry", "order food", "kuch accha khana") can't be acted on.
const NO_FOOD_WORDS = new Set([
  "i", "i'm", "im", "i'd", "me", "my", "am", "a", "an", "the", "to", "for", "so", "very", "really", "just",
  "some", "something", "anything", "food", "order", "get", "want", "would", "like", "please", "can", "you",
  "eat", "hungry", "nice", "good", "tasty", "hi", "hey", "hello",
  "kuch", "khana", "chahiye", "mujhe", "bhook", "bhookh", "lagi", "hai", "accha", "acha", "achha", "yaar",
]);

export function namesNoFood(text: string) {
  const words = normalize(text).split(" ").filter(Boolean);
  return words.length > 0 && words.every((w) => NO_FOOD_WORDS.has(w));
}

export function asksToCancel(text: string) {
  return /\bcancel\b/.test(normalize(text));
}

export function allowsCartReplace(text: string) {
  return isYes(text) || /\b(clear|replace|empty|switch|start over|new cart|remove everything)\b/.test(normalize(text));
}

// What happened so far, read from the stored history and this turn's calls.
export type TurnFacts = {
  latestUserText: string;
  // confirmation id from the newest successful preview_order before this turn
  previewFromEarlierTurn: string | null;
  // the user said yes once to that preview (above Rs 2000) and was asked again
  highTotalAskedBefore: boolean;
  previewedThisTurn: boolean;
  placedThisTurn: boolean;
};

export function toolsToOffer(names: string[], f: TurnFacts) {
  const canPlace = f.previewFromEarlierTurn && !f.previewedThisTurn && !f.placedThisTurn && isYes(f.latestUserText);
  return names.filter((n) => (n === "place_order" ? canPlace : true));
}

type Check = { ok: true; args: Record<string, unknown> } | { ok: false; reason: string };

export function checkCall(name: string, args: Record<string, unknown>, f: TurnFacts): Check {
  if (name === "place_order") {
    if (f.placedThisTurn) return { ok: false, reason: "Only one place_order per user message." };
    if (f.previewedThisTurn || !f.previewFromEarlierTurn) {
      return { ok: false, reason: "Show the preview to the user and wait for their reply before placing." };
    }
    if (!isYes(f.latestUserText)) {
      return { ok: false, reason: "The user has not said yes to the preview. Ask them to confirm." };
    }
    return {
      ok: true,
      args: { confirmation_id: f.previewFromEarlierTurn, confirm_high_total: f.highTotalAskedBefore },
    };
  }
  if (name === "cancel_order" && !asksToCancel(f.latestUserText)) {
    return { ok: false, reason: "Only cancel when the user asks to cancel." };
  }
  if (name === "add_to_cart" && args.replace_cart === true && !allowsCartReplace(f.latestUserText)) {
    return { ok: true, args: { ...args, replace_cart: false } };
  }
  return { ok: true, args };
}
