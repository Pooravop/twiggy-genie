import { describe, expect, it } from "vitest";
import { digest, factsFromHistory, type Stored, toModelMessages } from "@/genie/history";

const call = (id: string, name: string, args = "{}") => ({ id, type: "function" as const, function: { name, arguments: args } });

const history: Stored[] = [
  { role: "user", content: "kadai paneer" },
  { role: "assistant", content: null, tool_calls: [call("c1", "get_menu", '{"restaurant_id":"R025"}')] },
  { role: "tool", tool_call_id: "c1", content: '{"dishes":["a long menu"]}', _tool: "get_menu", _status: "ok" },
  { role: "assistant", content: null, tool_calls: [call("c2", "preview_order")] },
  { role: "tool", tool_call_id: "c2", content: '{"confirmation_id":"conf_1","total":272}', _tool: "preview_order", _status: "ok" },
  { role: "assistant", content: "Rs 272. Place it?" },
  { role: "user", content: "yes" },
];

describe("toModelMessages", () => {
  it("trims tool results from earlier turns but keeps the calls and their ids", () => {
    const out = toModelMessages(history);
    expect(out[1]).toEqual({ role: "assistant", content: null, tool_calls: [call("c1", "get_menu", '{"restaurant_id":"R025"}')] });
    expect(out[2]).toEqual({ role: "tool", tool_call_id: "c1", content: expect.stringMatching(/^\(older result/) });
    expect(out.at(-1)).toEqual({ role: "user", content: "yes" });
  });

  it("shrinks an old search to dish ids, names and prices", () => {
    const search = JSON.stringify({
      results: [{ id: "R085", name: "Sweet Corner 85", rating: 4.6, top_dishes: [{ id: "D2114", name: "Mysore Masala Dosa", price: 272, rating: 4.7 }] }],
    });
    expect(digest(search)).toContain("R085 Sweet Corner 85: D2114 Mysore Masala Dosa Rs 272");
    expect(digest(search)).not.toContain("4.7");
    const menu = JSON.stringify({ restaurant: { id: "R001", name: "Chaat Hub 1" }, dishes: [{ id: "D0001", name: "Dosa", price: 343 }] });
    expect(digest(menu)).toContain("R001 Chaat Hub 1: D0001 Dosa Rs 343");
    expect(digest("RESTAURANT_NOT_FOUND: nope")).toMatch(/trimmed/);
  });

  it("keeps small results like the preview, so the model can see what the user said yes to", () => {
    const out = toModelMessages(history);
    expect(out[4]).toEqual({ role: "tool", tool_call_id: "c2", content: expect.stringContaining("conf_1") });
  });

  it("never sends our own _ keys to the model", () => {
    expect(JSON.stringify(toModelMessages(history))).not.toMatch(/"_tool"|"_status"/);
  });
});

describe("factsFromHistory", () => {
  it("finds the latest preview", () => {
    expect(factsFromHistory(history, "yes").previewFromEarlierTurn).toBe("conf_1");
  });

  it("forgets the preview once an order was placed with it", () => {
    const placed: Stored[] = [
      ...history,
      { role: "assistant", content: null, tool_calls: [call("c3", "place_order")] },
      { role: "tool", tool_call_id: "c3", content: '{"order_id":5}', _tool: "place_order", _status: "ok" },
    ];
    expect(factsFromHistory(placed, "yes").previewFromEarlierTurn).toBeNull();
  });

  it("remembers that the high total was already asked about", () => {
    const asked: Stored[] = [
      ...history,
      { role: "assistant", content: null, tool_calls: [call("c3", "place_order")] },
      { role: "tool", tool_call_id: "c3", content: "HIGH_TOTAL_NEEDS_SECOND_YES: ...", _tool: "place_order", _status: "error" },
    ];
    const f = factsFromHistory(asked, "yes");
    expect(f.highTotalAskedBefore).toBe(true);
    expect(f.previewFromEarlierTurn).toBe("conf_1");
  });

  it("counts the second yes when the model asked again on its own", () => {
    const big = (afterYes: Stored) => [
      { role: "user", content: "10 kadai paneer" },
      { role: "assistant", content: null, tool_calls: [call("c1", "preview_order")] },
      { role: "tool", tool_call_id: "c1", content: '{"confirmation_id":"conf_2","total":2280,"needs_extra_confirmation":true}', _tool: "preview_order", _status: "ok" },
      { role: "assistant", content: "Rs 2280, that is above Rs 2000. Place it?" },
      { role: "user", content: "yes, place it" },
      afterYes,
    ] as Stored[];

    const askedAgain = factsFromHistory(big({ role: "assistant", content: "Please confirm once more: Rs 2280?" }), "yes");
    expect(askedAgain).toMatchObject({ previewFromEarlierTurn: "conf_2", highTotalAskedBefore: true });
    // an error reply is not Genie asking again
    const failed = factsFromHistory(big({ role: "assistant", content: "I could not reach the model.", _error: true }), "yes");
    expect(failed.highTotalAskedBefore).toBe(false);
  });

  it("does not treat a small order's yes as a second yes", () => {
    const small: Stored[] = [...history, { role: "assistant", content: "Anything else?" }];
    expect(factsFromHistory(small, "yes").highTotalAskedBefore).toBe(false);
  });

  it("doesn't count a preview the user never saw because the model failed after it", () => {
    const unseen: Stored[] = [
      { role: "user", content: "add it and preview" },
      { role: "assistant", content: null, tool_calls: [call("c9", "preview_order")] },
      { role: "tool", tool_call_id: "c9", content: '{"confirmation_id":"conf_9"}', _tool: "preview_order", _status: "ok" },
      { role: "assistant", content: "I could not reach the language model just now.", _error: true },
    ];
    expect(factsFromHistory(unseen, "haan").previewFromEarlierTurn).toBeNull();
  });

  it("ignores calls Genie blocked", () => {
    const blocked: Stored[] = [
      ...history,
      { role: "assistant", content: null, tool_calls: [call("c3", "place_order")] },
      { role: "tool", tool_call_id: "c3", content: "BLOCKED_BY_GENIE: ...", _tool: "place_order", _status: "blocked" },
    ];
    expect(factsFromHistory(blocked, "yes").previewFromEarlierTurn).toBe("conf_1");
  });
});
