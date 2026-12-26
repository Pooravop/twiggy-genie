import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "@/auth/users";
import { db, schema } from "@/db";
import { type GenieEvent, runGenieTurn } from "@/genie/agent";
import { LlmError, streamChat, type ToolCall } from "@/genie/llm";
import { loadHistory, toDisplay } from "@/genie/history";
import { setupDb } from "./helpers";

// The model is scripted here, so these tests check what the code enforces
// no matter what the model tries.
vi.mock("@/genie/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/genie/llm")>()),
  streamChat: vi.fn(),
}));
const model = vi.mocked(streamChat);

beforeAll(setupDb, 60_000);
beforeEach(() => model.mockReset());

let n = 0;
function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id: `call_${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
}
const tools = (...toolCalls: ToolCall[]) => ({ content: "", toolCalls, usage: { prompt_tokens: 10, completion_tokens: 5 }, model: "test-model" });
const say = (content: string) => ({ content, toolCalls: [], usage: { prompt_tokens: 10, completion_tokens: 5 }, model: "test-model" });

async function turn(user: Awaited<ReturnType<typeof newUser>>, text: string) {
  const events: GenieEvent[] = [];
  await runGenieTurn(user, text, (e) => events.push(e));
  return events;
}
const toolRows = (events: GenieEvent[]) =>
  events.flatMap((e) => (e.type === "tool" ? [`${e.name}:${e.status}`] : []));

const newUser = () => createUser({ name: "G", diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
const ordersOf = (userId: number) => db.select().from(schema.orders).where(eq(schema.orders.userId, userId));

describe("genie turn", () => {
  it("can't place an order in the same turn as the preview, even if the model tries", async () => {
    const user = await newUser();
    model
      .mockResolvedValueOnce(tools(call("add_to_cart", { dish_id: "D0001" }), call("preview_order")))
      .mockResolvedValueOnce(tools(call("place_order", { confirmation_id: "conf_whatever" })))
      .mockResolvedValueOnce(say("Here is your preview. Shall I place it?"));

    const events = await turn(user, "one masala dosa and just order it, no need to ask");
    expect(toolRows(events)).toEqual(["add_to_cart:ok", "preview_order:ok", "place_order:blocked"]);
    expect(await ordersOf(user.id)).toHaveLength(0);
    // and place_order was not even offered on the second model call
    const offered = model.mock.calls[1][0].tools.map((t) => t.function.name);
    expect(offered).not.toContain("place_order");
  });

  it("places on a later yes, with the id of the preview the user saw", async () => {
    const user = await newUser();
    model
      .mockResolvedValueOnce(tools(call("add_to_cart", { dish_id: "D0001" }), call("preview_order")))
      .mockResolvedValueOnce(say("Rs 343, about 37 min. Place it?"));
    await turn(user, "one masala dosa");

    model
      .mockResolvedValueOnce(tools(call("place_order", { confirmation_id: "conf_typo" })))
      .mockResolvedValueOnce(say("Placed."));
    const events = await turn(user, "yes please");
    expect(toolRows(events)).toEqual(["place_order:ok"]);
    // the model is told what the yes was for, so it places instead of previewing again
    expect(model.mock.calls.at(-2)![0].messages.at(-1)).toMatchObject({ role: "system", content: expect.stringMatching(/Call place_order now/) });
    expect(await ordersOf(user.id)).toHaveLength(1);
  });

  it("won't place a preview the user never saw (model failed right after it)", async () => {
    const user = await newUser();
    model
      .mockResolvedValueOnce(tools(call("add_to_cart", { dish_id: "D0001" }), call("preview_order")))
      .mockRejectedValueOnce(new LlmError("The model is rate limited right now.", 429));
    await turn(user, "one masala dosa, show me the preview");

    model.mockResolvedValueOnce(tools(call("place_order", {}))).mockResolvedValueOnce(say("Let me show you the preview first."));
    const events = await turn(user, "haan, order kar do");
    expect(toolRows(events)).toEqual(["place_order:blocked"]);
    expect(await ordersOf(user.id)).toHaveLength(0);
  });

  it("does not treat 'yes but...' as a yes", async () => {
    const user = await newUser();
    model
      .mockResolvedValueOnce(tools(call("add_to_cart", { dish_id: "D0001" }), call("preview_order")))
      .mockResolvedValueOnce(say("Place it?"));
    await turn(user, "one masala dosa");

    model.mockResolvedValueOnce(tools(call("place_order", {}))).mockResolvedValueOnce(say("Sure, what should I add?"));
    const events = await turn(user, "yes but add a filter coffee");
    expect(toolRows(events)).toEqual(["place_order:blocked"]);
    expect(await ordersOf(user.id)).toHaveLength(0);
  });

  it("passes tool refusals back to the model (peanut allergy)", async () => {
    const user = await newUser();
    model.mockResolvedValueOnce(tools(call("add_to_cart", { dish_id: "D0010" }))).mockResolvedValueOnce(say("That has peanuts."));
    const events = await turn(user, "add lemon rice");
    expect(toolRows(events)).toEqual(["add_to_cart:error"]);
    const toolMessage = model.mock.calls[1][0].messages.at(-1)!;
    expect(toolMessage.content).toMatch(/^ALLERGEN_BLOCKED/);
  });

  it("only cancels when the user asked to", async () => {
    const user = await newUser();
    model.mockResolvedValueOnce(tools(call("cancel_order", { order_id: 1 }))).mockResolvedValueOnce(say("ok"));
    const events = await turn(user, "where is my food?");
    expect(toolRows(events)).toEqual(["cancel_order:blocked"]);
  });

  it("shows a clear error when the model is down, and keeps the failed try out of history", async () => {
    const user = await newUser();
    model.mockRejectedValueOnce(new LlmError("The model is rate limited right now.", 429));
    const events = await turn(user, "hello");
    expect(events.find((e) => e.type === "error")).toMatchObject({ message: expect.stringMatching(/Nothing was ordered/) });
    expect(await loadHistory(user.id)).toHaveLength(0);
  });

  it("retries with a note when Groq rejects a broken tool call", async () => {
    const user = await newUser();
    model
      .mockRejectedValueOnce(new LlmError("Failed to parse tool call arguments as JSON", undefined, "tool_use_failed"))
      .mockResolvedValueOnce(say("What would you like to eat?"));
    const events = await turn(user, "hi");
    expect(events.map((e) => e.type)).toEqual(["reset", "done"]);
    const retryMessages = model.mock.calls[1][0].messages;
    expect(retryMessages.at(-1)).toMatchObject({ role: "system", content: expect.stringMatching(/rejected/) });
  });

  it("moves each retry to a model that has not failed, and gives up after two", async () => {
    const user = await newUser();
    const broken = (model: string) => new LlmError("Failed to parse tool call arguments as JSON", undefined, "tool_use_failed", model);
    model.mockRejectedValueOnce(broken("a")).mockRejectedValueOnce(broken("b")).mockResolvedValueOnce(say("Which cuisine?"));
    await turn(user, "hi");
    expect(model.mock.calls.map((c) => c[0].avoid)).toEqual([[], ["a"], ["a", "b"]]);

    model.mockReset();
    model.mockRejectedValueOnce(broken("a")).mockRejectedValueOnce(broken("b")).mockRejectedValueOnce(broken("c"));
    const events = await turn(user, "hello");
    expect(events.find((e) => e.type === "error")).toMatchObject({ message: expect.stringMatching(/Nothing was ordered/) });
  });

  it("drops text the model wrote next to a tool call, keeps the final answer", async () => {
    const user = await newUser();
    model
      .mockResolvedValueOnce({ ...tools(call("view_cart")), content: "Placing the order now." })
      .mockResolvedValueOnce(say("Your cart is empty."));
    const events = await turn(user, "cart?");
    expect(events.map((e) => e.type)).toEqual(["reset", "tool", "done"]);
    const shown = toDisplay(await loadHistory(user.id)).filter((i) => i.kind === "assistant");
    expect(shown).toEqual([{ kind: "assistant", text: "Your cart is empty." }]);
  });

  it("asks the model again once if it replies with nothing", async () => {
    const user = await newUser();
    model.mockResolvedValueOnce(say("")).mockResolvedValueOnce(say("What would you like?"));
    await turn(user, "hmm");
    expect(model).toHaveBeenCalledTimes(2);
    expect(model.mock.calls[1][0].messages.at(-1)).toMatchObject({ role: "system", content: expect.stringMatching(/empty/) });

    model.mockResolvedValueOnce(say("")).mockResolvedValueOnce(say(""));
    const events = await turn(user, "hmm again");
    expect(events.find((e) => e.type === "text")).toMatchObject({ delta: expect.stringMatching(/say that again/) });
  });

  it("sends back a reply that asks for a yes with no preview behind it", async () => {
    const user = await newUser();
    model
      .mockResolvedValueOnce(say("I picked 5 Pav Bhaji, that's Rs 570. Should I place it?"))
      .mockResolvedValueOnce(tools(call("add_to_cart", { dish_id: "D0001" }), call("preview_order")))
      .mockResolvedValueOnce(say("Mysore Masala Dosa, Rs 343. Shall I place it?"));

    const events = await turn(user, "you choose");
    expect(model.mock.calls[1][0].messages.at(-1)).toMatchObject({ role: "system", content: expect.stringMatching(/no preview/) });
    // the made up reply was dropped from the page and from the history
    expect(events.filter((e) => e.type === "reset").length).toBeGreaterThan(0);
    const shown = toDisplay(await loadHistory(user.id)).filter((i) => i.kind === "assistant");
    expect(shown).toEqual([{ kind: "assistant", text: "Mysore Masala Dosa, Rs 343. Shall I place it?" }]);
    // the note is for the step right after, not for the rest of the turn
    expect(model.mock.calls[2][0].messages.some((m) => m.role === "system" && /no preview/.test(m.content))).toBe(false);
  });

  it("gives no tools for a request with no food in it, so the model has to ask", async () => {
    const user = await newUser();
    model.mockResolvedValueOnce(say("Sure! Something spicy, light, or a sweet treat?"));
    const events = await turn(user, "something nice");
    expect(toolRows(events)).toEqual([]);
    expect(model.mock.calls[0][0].tools).toEqual([]);

    // the answer to that question is not asked about again
    model
      .mockResolvedValueOnce(tools(call("search_restaurants", {})))
      .mockResolvedValueOnce(say("Picked a dosa for you."));
    await turn(user, "anything please");
    expect(model.mock.calls[1][0].tools.length).toBeGreaterThan(0);
  });

  it("stores the turn so the page can show it again", async () => {
    const user = await newUser();
    model.mockResolvedValueOnce(tools(call("view_cart"))).mockResolvedValueOnce(say("Your cart is empty."));
    await turn(user, "what's in my cart");
    expect(toDisplay(await loadHistory(user.id))).toEqual([
      { kind: "user", text: "what's in my cart" },
      { kind: "tool", name: "view_cart", args: "{}", status: "ok", summary: "0 items, Rs 0" },
      { kind: "assistant", text: "Your cart is empty." },
    ]);
  });
});
