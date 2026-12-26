import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { User } from "@/auth/users";
import { createTwiggyServer } from "@/mcp/tools";
import { type ChatMessage, LlmError, streamChat, type ToolDef, type Usage } from "./llm";
import { factsFromHistory, loadHistory, saveMessages, type Stored, summarize, toModelMessages } from "./history";
import { compactResult, smallerSearch } from "./compact";
import { asksToPlaceOrder, checkCall, namesNoFood, toolsToOffer } from "./policy";
import { systemPrompt } from "./prompt";
import { describeUsual, usualDishes } from "./usual";

const MAX_STEPS = 8;

// The chat route may run for 60s on Vercel. Waiting for rate limits stops
// in time to still answer.
function turnDeadline(started: number) {
  return started + Number(process.env.GENIE_TURN_LIMIT_S || 50) * 1000;
}

export type GenieEvent =
  | { type: "text"; delta: string }
  // the text streamed since the last tool call was thrown away, the page should drop it
  | { type: "reset" }
  | { type: "tool"; name: string; args: string; status: "ok" | "error" | "blocked"; summary: string }
  // usage per model, since a turn can move to the next model mid way
  | { type: "done"; tool_calls: number; ms: number; usage: Record<string, Usage> }
  | { type: "error"; message: string };

// Genie is an MCP client of the same Twiggy server outside clients use, so it
// gets exactly the same tools and guardrails. It runs in memory, bound to the
// logged in user, instead of calling our own /mcp over the network.
async function connectTools(user: User) {
  const server = createTwiggyServer(user);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "genie", version: "0.1.0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  const defs: ToolDef[] = tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
  return { client, defs };
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export async function runGenieTurn(user: User, userText: string, emit: (e: GenieEvent) => void) {
  const started = Date.now();
  const history = await loadHistory(user.id);
  const facts = factsFromHistory(history, userText);
  const usual = describeUsual(await usualDishes(user.id));
  const { client, defs } = await connectTools(user);
  const lastReply = history.findLast((m) => m.role === "assistant" && m.content && !m.tool_calls?.length);
  const mustAsk = namesNoFood(userText) && !lastReply?.content?.includes("?");

  const fresh: Stored[] = [{ role: "user", content: userText }];
  const usage: Record<string, Usage> = {};
  let toolCalls = 0;
  let nudged = false;
  let sentBackAt = -1;

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const offered = new Set(step === 0 && mustAsk ? [] : toolsToOffer(defs.map((d) => d.function.name), facts));
      const messages: ChatMessage[] = [
        { role: "system", content: systemPrompt(user, usual) },
        ...toModelMessages([...history, ...fresh]),
      ];
      if (step === 0 && offered.has("place_order")) {
        messages.push({
          role: "system",
          content: `The user said yes to the preview (${facts.previewFromEarlierTurn}). Call place_order now.`,
        });
      }
      if (step === 0 && mustAsk) {
        const offer = usual === "none yet" ? "They have no past orders." : "You can offer their usual.";
        messages.push({ role: "system", content: `The user named no food. Ask one short question about what they feel like. ${offer}` });
      }
      if (nudged) messages.push({ role: "system", content: "Your last reply was empty. Answer the user now." });
      if (sentBackAt >= 0 && step === sentBackAt + 1) {
        messages.push({
          role: "system",
          content: "You asked the user to confirm an order, but there is no preview. Add the dishes with add_to_cart and call preview_order first, then show what it returns.",
        });
      }
      const reply = await callModel(messages, defs.filter((d) => offered.has(d.function.name)), emit, turnDeadline(started));
      const used = (usage[reply.model] ??= { prompt_tokens: 0, completion_tokens: 0 });
      used.prompt_tokens += reply.usage?.prompt_tokens ?? 0;
      used.completion_tokens += reply.usage?.completion_tokens ?? 0;

      if (!reply.toolCalls.length) {
        // gpt-oss sometimes spends the whole reply on reasoning and says nothing
        if (!reply.content.trim() && !nudged) {
          nudged = true;
          continue;
        }
        // the model has asked for a yes to a cart and total it made up, with no
        // tool calls behind it. Send it back once to do it properly.
        const hasPreview = facts.previewedThisTurn || facts.previewFromEarlierTurn;
        if (sentBackAt < 0 && !hasPreview && asksToPlaceOrder(reply.content)) {
          sentBackAt = step;
          emit({ type: "reset" });
          continue;
        }
        const text = reply.content.trim() ? reply.content : "Sorry, I lost my train of thought. Could you say that again?";
        if (!reply.content.trim()) emit({ type: "text", delta: text });
        fresh.push({ role: "assistant", content: text });
        break;
      }
      fresh.push({ role: "assistant", content: reply.content || null, tool_calls: reply.toolCalls });
      // text written next to a tool call is usually "let me check" or jumps ahead
      // of the result, so the page drops it and shows only the final answer
      if (reply.content) emit({ type: "reset" });

      for (const call of reply.toolCalls) {
        toolCalls++;
        const name = call.function.name;
        const args = parseArgs(call.function.arguments);
        const check = !args
          ? { ok: false as const, reason: "Arguments were not valid JSON." }
          : !offered.has(name)
            ? { ok: false as const, reason: `${name} is not available right now.` }
            : checkCall(name, args, facts);

        let content: string;
        let status: "ok" | "error" | "blocked";
        if (!check.ok) {
          content = `BLOCKED_BY_GENIE: ${check.reason}`;
          status = "blocked";
        } else {
          const result = await client.callTool({ name, arguments: smallerSearch(name, check.args) });
          const text = (result.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
          content = compactResult(name, text);
          status = result.isError ? "error" : "ok";
          if (name === "preview_order" && status === "ok") facts.previewedThisTurn = true;
          if (name === "place_order") facts.placedThisTurn = true;
        }

        fresh.push({ role: "tool", tool_call_id: call.id, content, _tool: name, _status: status });
        emit({ type: "tool", name, args: JSON.stringify(check.ok ? check.args : args ?? {}), status, summary: summarize(content, status) });
      }

      if (step === MAX_STEPS - 1) {
        const text = "Sorry, that took too many steps. Could you say it a bit more simply?";
        fresh.push({ role: "assistant", content: text, _error: true });
        emit({ type: "text", delta: text });
      }
    }
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    const text =
      err.status === 429
        ? `${err.message}. Nothing was ordered, please try again then.`
        : `I could not reach the language model just now (${err.message}). Nothing was ordered, please try again.`;
    emit({ type: "error", message: text });
    // if no tool ran, nothing happened: keep the failed attempt out of the history
    if (toolCalls === 0) fresh.length = 0;
    else fresh.push({ role: "assistant", content: text, _error: true });
  } finally {
    await saveMessages(user.id, fresh);
    await client.close();
  }

  const ms = Date.now() - started;
  // one line per turn for the logs and the eval report, no message text
  if (process.env.TOOL_LOG !== "off") {
    console.info(JSON.stringify({ event: "genie_turn", user: user.id, tool_calls: toolCalls, ms, usage }));
  }
  emit({ type: "done", tool_calls: toolCalls, ms, usage });
}

// Groq rejects the whole reply when the model writes broken tool call JSON or
// calls a tool we didn't offer (like place_order before the user's yes).
// Retry with a note saying what went wrong, after telling the page to drop
// the half-streamed text. The same model tends to make the same mistake
// again, so each retry goes to a model that hasn't failed yet. In the eval
// two models in a row wrote broken JSON for the same request.
const BAD_TOOL_CALL_RETRIES = 2;

function badToolCall(err: unknown): err is LlmError {
  return err instanceof LlmError && (err.code === "tool_use_failed" || /tool call/i.test(err.message));
}

async function callModel(messages: ChatMessage[], tools: ToolDef[], emit: (e: GenieEvent) => void, deadline: number) {
  const onText = (delta: string) => emit({ type: "text", delta });
  const failed: string[] = [];
  let note: ChatMessage | null = null;
  for (let attempt = 0; ; attempt++) {
    try {
      return await streamChat({ messages: note ? [...messages, note] : messages, tools, onText, deadline, avoid: [...failed] });
    } catch (err) {
      if (!badToolCall(err) || attempt >= BAD_TOOL_CALL_RETRIES) throw err;
      emit({ type: "reset" });
      if (err.model) failed.push(err.model);
      note = {
        role: "system",
        content:
          `Your last reply was rejected: ${err.message}. Only call the tools you were given, with valid JSON ` +
          "arguments. If place_order is not available, show the preview and ask the user to confirm.",
      };
    }
  }
}
