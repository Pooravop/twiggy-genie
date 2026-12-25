// Minimal client for Groq's OpenAI-compatible chat API, streaming.
// Text deltas go to onText as they arrive, tool calls are collected and
// returned at the end. Reasoning deltas from gpt-oss are ignored.

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolDef = {
  type: "function";
  function: { name: string; description?: string; parameters: Record<string, unknown> };
};

export type Usage = { prompt_tokens: number; completion_tokens: number };

export class LlmError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string,
  ) {
    super(message);
  }
}

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MAX_RATE_LIMIT_WAIT_S = 20;

export function genieModel() {
  return process.env.GENIE_MODEL || "openai/gpt-oss-120b";
}

type Chunk = {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
  x_groq?: { usage?: Usage };
};

export async function streamChat(opts: {
  messages: ChatMessage[];
  tools: ToolDef[];
  onText: (delta: string) => void;
}) {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new LlmError("GROQ_API_KEY is not set on the server.");

  const send = () =>
    fetch(GROQ_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: genieModel(),
        messages: opts.messages,
        tools: opts.tools.length ? opts.tools : undefined,
        stream: true,
        temperature: 0.2,
        reasoning_effort: process.env.GENIE_REASONING || "low",
      }),
    });

  let res = await send();
  // per-minute token limit: wait once if Groq says it frees up soon
  const wait = Number(res.headers.get("retry-after"));
  if (res.status === 429 && wait > 0 && wait <= MAX_RATE_LIMIT_WAIT_S) {
    await new Promise((r) => setTimeout(r, wait * 1000));
    res = await send();
  }

  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
    const message = res.status === 429 ? "The model is rate limited right now." : body?.error?.message ?? "No answer from the model.";
    throw new LlmError(message, res.status, body?.error?.code);
  }

  let content = "";
  const calls: ToolCall[] = [];
  let usage: Usage | null = null;

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
      const chunk = JSON.parse(line.slice(6)) as Chunk & { error?: { message?: string; code?: string } };
      if (chunk.error) {
        throw new LlmError(chunk.error.message ?? "The model stopped with an error.", undefined, chunk.error.code);
      }

      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
        opts.onText(delta.content);
      }
      // tool calls can arrive in pieces, keyed by index
      for (const t of delta?.tool_calls ?? []) {
        calls[t.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
        const call = calls[t.index];
        if (t.id) call.id = t.id;
        if (t.function?.name) call.function.name += t.function.name;
        if (t.function?.arguments) call.function.arguments += t.function.arguments;
      }
      if (chunk.x_groq?.usage) usage = chunk.x_groq.usage;
    }
  }

  return { content, toolCalls: calls.filter(Boolean), usage };
}
