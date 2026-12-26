// Minimal client for an OpenAI-compatible chat API, streaming. Groq by default,
// any other provider with the same API works through LLM_BASE_URL.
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
    public model?: string,
  ) {
    super(message);
  }
}

// On Groq's free plan every model has its own daily and per minute limit, so
// when one runs out the next one in the list takes over.
const DEFAULT_MODELS = "openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b";

export function genieModels() {
  return (process.env.GENIE_MODELS || DEFAULT_MODELS)
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
}

function chatUrl() {
  return `${process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1"}/chat/completions`;
}

// A model that frees up within this many seconds is worth waiting for:
// in the eval, qwen took over for a 1s wait on gpt-oss-120b and made up a
// cart and a total without calling the tools.
const SHORT_WAIT_S = 10;

function maxWaitMs() {
  return Number(process.env.LLM_MAX_WAIT_S || 20) * 1000;
}

// Models that were rate limited or down, and until when. Lives as long as the
// server instance does, which is enough to stop asking a model that is out for
// the day on every request.
const restingUntil = new Map<string, number>();

export function resetModelRest() {
  restingUntil.clear();
}

function rest(model: string, res: Response) {
  const seconds = Number(res.headers.get("retry-after")) || 60;
  restingUntil.set(model, Date.now() + seconds * 1000);
  if (process.env.TOOL_LOG !== "off") {
    const h = (name: string) => res.headers.get(name);
    console.info(JSON.stringify({
      event: "llm_resting", model, status: res.status, seconds,
      requests_left: h("x-ratelimit-remaining-requests"), tokens_left: h("x-ratelimit-remaining-tokens"),
    }));
  }
}

// rate limits, a model that was removed, or the provider being overloaded
function tryNextModel(status: number) {
  return status === 429 || status === 404 || status >= 500;
}

type Chunk = {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
  usage?: Usage;
  x_groq?: { usage?: Usage };
  error?: { message?: string; code?: string };
};

export async function streamChat(opts: {
  messages: ChatMessage[];
  tools: ToolDef[];
  onText: (delta: string) => void;
  // models to try last, like one that just wrote a broken tool call
  avoid?: string[];
  // stop waiting for rate limits after this time (ms since epoch)
  deadline?: number;
}) {
  const key = process.env.LLM_API_KEY || process.env.GROQ_API_KEY;
  if (!key) throw new LlmError("GROQ_API_KEY is not set on the server.");

  // a connection that fails or times out gets one more try, then a clear error
  const send = async (model: string) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await post(model);
      } catch (err) {
        if (attempt > 0) throw new LlmError("Could not connect to the model.", undefined, "network", model);
        console.warn("llm connect failed, trying again", err instanceof Error ? err.message : err);
      }
    }
  };
  const post = (model: string) =>
    fetch(chatUrl(), {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: opts.messages,
        tools: opts.tools.length ? opts.tools : undefined,
        stream: true,
        temperature: 0.2,
        // only the gpt-oss models take this, others reject it
        ...(model.includes("gpt-oss") && { reasoning_effort: process.env.GENIE_REASONING || "low" }),
      }),
    });

  const avoid = opts.avoid ?? [];
  const all = genieModels();
  const models = [...all.filter((m) => !avoid.includes(m)), ...all.filter((m) => avoid.includes(m))];
  // The per minute token limit (8K on the free plan) fits about two calls,
  // so a busy turn often finds every model resting for a few seconds. Keep
  // going round until one is free, up to LLM_MAX_WAIT_S.
  const giveUpAt = Math.min(Date.now() + maxWaitMs(), opts.deadline ?? Infinity);
  for (;;) {
    for (const model of models) {
      if ((restingUntil.get(model) ?? 0) > Date.now()) continue;
      let res = await send(model);
      const wait = Number(res.headers.get("retry-after"));
      if (res.status === 429 && wait > 0 && wait <= SHORT_WAIT_S && Date.now() + wait * 1000 < giveUpAt) {
        await new Promise((r) => setTimeout(r, wait * 1000 + 200));
        res = await send(model);
      }
      if (res.ok && res.body) {
        try {
          return { ...(await readStream(res.body, opts.onText)), model };
        } catch (err) {
          if (err instanceof LlmError) {
            err.model = model;
            throw err;
          }
          throw new LlmError("The connection to the model dropped.", undefined, "network", model);
        }
      }
      if (!tryNextModel(res.status)) {
        const body = (await res.json().catch(() => null)) as Chunk | null;
        throw new LlmError(body?.error?.message ?? "No answer from the model.", res.status, body?.error?.code);
      }
      rest(model, res);
    }
    const soonest = Math.min(...models.map((m) => restingUntil.get(m) ?? 0));
    if (soonest > giveUpAt) {
      // on the free plan this can be minutes, so say how long
      const minutes = Math.ceil((soonest - Date.now()) / 60_000);
      throw new LlmError(`The free model limit is used up, so it is rate limited for about ${minutes} more minute${minutes === 1 ? "" : "s"}`, 429);
    }
    await new Promise((r) => setTimeout(r, Math.max(soonest - Date.now(), 0) + 200));
  }
}

async function readStream(body: ReadableStream, onText: (delta: string) => void) {
  let content = "";
  const calls: ToolCall[] = [];
  let usage: Usage | null = null;

  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
      const chunk = JSON.parse(line.slice(6)) as Chunk;
      if (chunk.error) {
        throw new LlmError(chunk.error.message ?? "The model stopped with an error.", undefined, chunk.error.code);
      }

      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
        onText(delta.content);
      }
      // tool calls can arrive in pieces, keyed by index
      for (const t of delta?.tool_calls ?? []) {
        calls[t.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
        const call = calls[t.index];
        if (t.id) call.id = t.id;
        if (t.function?.name) call.function.name += t.function.name;
        if (t.function?.arguments) call.function.arguments += t.function.arguments;
      }
      const u = chunk.x_groq?.usage ?? chunk.usage;
      if (u) usage = u;
    }
  }

  return { content, toolCalls: calls.filter(Boolean), usage };
}
