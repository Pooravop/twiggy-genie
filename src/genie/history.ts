import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import type { ChatMessage } from "./llm";
import { isYes, type TurnFacts } from "./policy";

// A stored message is a ChatMessage plus a few keys starting with "_" that
// are ours (tool name and outcome). They are stripped before the model sees it.
export type ToolStatus = "ok" | "error" | "blocked";
// _error marks our own "couldn't reach the model" replies.
export type Stored = ChatMessage & { _tool?: string; _status?: ToolStatus; _error?: boolean };

const KEEP_MESSAGES = 60;
const FULL_RESULT_TURNS = 1;

export async function loadHistory(userId: number): Promise<Stored[]> {
  const rows = await db
    .select()
    .from(schema.chatMessages)
    .where(eq(schema.chatMessages.userId, userId))
    .orderBy(asc(schema.chatMessages.id));
  const messages = rows.map((r) => r.message as Stored);
  // start at a user message so a tool result is never cut off from its call
  let start = Math.max(0, messages.length - KEEP_MESSAGES);
  while (start < messages.length && messages[start].role !== "user") start++;
  return messages.slice(start);
}

export async function saveMessages(userId: number, messages: Stored[]) {
  if (!messages.length) return;
  await db.insert(schema.chatMessages).values(messages.map((message) => ({ userId, message })));
}

export async function clearHistory(userId: number) {
  await db.delete(schema.chatMessages).where(eq(schema.chatMessages.userId, userId));
}

// Search and menu results are big and get resent on every step, so only the
// current turn keeps them in full. Earlier ones shrink to one line per dish
// with its id and price: with nothing left, the model guessed a dish id when
// the user said "you choose" to a list it had shown. Small results like
// previews and carts are kept: trimming a preview made the model preview
// again instead of placing.
const BIG_RESULTS = new Set(["search_restaurants", "get_menu"]);

type DigestDish = { id: string; name: string; price: number };
type DigestPlace = { id: string; name: string; top_dishes?: DigestDish[] };

export function digest(content: string) {
  try {
    const data = JSON.parse(content) as { results?: DigestPlace[]; restaurant?: DigestPlace; dishes?: DigestDish[] };
    const places = data.results ?? (data.restaurant ? [{ ...data.restaurant, top_dishes: data.dishes }] : []);
    const lines = places.map(
      (p) => `${p.id} ${p.name}: ${(p.top_dishes ?? []).map((d) => `${d.id} ${d.name} Rs ${d.price}`).join(", ")}`,
    );
    return `(older result, short form. Call the tool again for full details)\n${lines.join("\n")}`;
  } catch {
    return "(older result trimmed, call the tool again if you need it)";
  }
}

export function toModelMessages(history: Stored[]): ChatMessage[] {
  const userIdx = history.flatMap((m, i) => (m.role === "user" ? [i] : []));
  const cutoff = userIdx.length > FULL_RESULT_TURNS ? userIdx[userIdx.length - FULL_RESULT_TURNS] : 0;

  return history.map((m, i) => {
    if (m.role === "tool") {
      const trim = i < cutoff && BIG_RESULTS.has(m._tool ?? "");
      const content = trim ? digest(m.content) : m.content;
      return { role: "tool", tool_call_id: m.tool_call_id, content };
    }
    if (m.role === "assistant") {
      return m.tool_calls?.length
        ? { role: "assistant", content: m.content, tool_calls: m.tool_calls }
        : { role: "assistant", content: m.content };
    }
    return { role: m.role, content: m.content };
  });
}

// Facts the ordering rules need, from everything before this turn.
// A preview only counts once Genie's reply after it reached the user. If the
// model failed right after preview_order, the user never saw it, so a "yes"
// can't be a yes to it.
// Above Rs 2000 the second yes counts once the user said yes to the shown
// preview and Genie answered: either place_order refused with
// HIGH_TOTAL_NEEDS_SECOND_YES, or the model asked again on its own (it reads
// needs_extra_confirmation in the preview and often does).
export function factsFromHistory(history: Stored[], latestUserText: string): TurnFacts {
  let preview: string | null = null;
  let unshown: string | null = null;
  let needsExtra = false;
  let unshownNeedsExtra = false;
  let highTotalAsked = false;
  let yesWaiting = false;

  for (const m of history) {
    if (m.role === "assistant" && !m.tool_calls?.length && m.content?.trim() && !m._error) {
      if (unshown) {
        preview = unshown;
        needsExtra = unshownNeedsExtra;
        unshown = null;
        highTotalAsked = yesWaiting = false;
      } else if (yesWaiting && needsExtra) {
        highTotalAsked = true;
        yesWaiting = false;
      }
    }
    if (m.role === "user" && preview && isYes(m.content)) yesWaiting = true;
    if (m.role !== "tool" || m._status === "blocked") continue;
    if (m._tool === "preview_order" && m._status === "ok") {
      unshown = confirmationIdOf(m.content);
      unshownNeedsExtra = needsExtraOf(m.content);
      preview = null;
    } else if (m._tool === "place_order") {
      if (m._status === "ok") preview = unshown = null;
      else if (m.content.startsWith("HIGH_TOTAL_NEEDS_SECOND_YES")) highTotalAsked = true;
    }
  }
  return {
    latestUserText,
    previewFromEarlierTurn: preview,
    highTotalAskedBefore: highTotalAsked,
    previewedThisTurn: false,
    placedThisTurn: false,
  };
}

function needsExtraOf(content: string) {
  try {
    return (JSON.parse(content) as { needs_extra_confirmation?: unknown }).needs_extra_confirmation === true;
  } catch {
    return false;
  }
}

function confirmationIdOf(content: string) {
  try {
    const id = (JSON.parse(content) as { confirmation_id?: unknown }).confirmation_id;
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}

// What the chat page shows: user and assistant text, and one row per tool call.
export type DisplayItem =
  | { kind: "user" | "assistant"; text: string }
  | { kind: "tool"; name: string; args: string; status: ToolStatus; summary: string };

export function toDisplay(history: Stored[]): DisplayItem[] {
  const calls = new Map<string, { name: string; args: string }>();
  const items: DisplayItem[] = [];
  for (const m of history) {
    if (m.role === "user") items.push({ kind: "user", text: m.content });
    else if (m.role === "assistant") {
      for (const c of m.tool_calls ?? []) calls.set(c.id, { name: c.function.name, args: c.function.arguments });
      if (!m.tool_calls?.length && m.content?.trim()) items.push({ kind: "assistant", text: m.content });
    } else if (m.role === "tool") {
      const call = calls.get(m.tool_call_id);
      items.push({
        kind: "tool",
        name: call?.name ?? m._tool ?? "tool",
        args: call?.args ?? "{}",
        status: m._status ?? "ok",
        summary: summarize(m.content, m._status ?? "ok"),
      });
    }
  }
  return items;
}

// one short line for the tool row: the error code, or a hint of what came back
export function summarize(content: string, status: ToolStatus) {
  if (status !== "ok") return content.slice(0, 160);
  try {
    const data = JSON.parse(content) as Record<string, unknown>;
    if (Array.isArray(data.results)) return `${data.results.length} restaurants`;
    if (Array.isArray(data.dishes)) return `${data.dishes.length} dishes`;
    if ("confirmation_id" in data) return `total Rs ${data.total}, ETA ${data.delivery_eta_minutes} min`;
    if ("order_id" in data) return `order ${data.order_id}: ${data.status}`;
    if (Array.isArray(data.items)) return `${data.items.length} items, Rs ${data.item_total}`;
  } catch {
    // not JSON, fall through
  }
  return "done";
}
