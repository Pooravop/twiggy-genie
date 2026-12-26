import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlmError, resetModelRest, streamChat } from "@/genie/llm";

function sse(...chunks: object[]) {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200 });
}

function limited(retryAfter: number) {
  return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
    status: 429,
    headers: { "retry-after": String(retryAfter) },
  });
}

const fetchMock = vi.fn<typeof fetch>();
const sentModels = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model);
const ask = () => streamChat({ messages: [{ role: "user", content: "hi" }], tools: [], onText: () => {} });

beforeEach(() => {
  resetModelRest();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("GENIE_MODELS", "big,small");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("streamChat model chain", () => {
  it("moves to the next model when the first is rate limited", async () => {
    fetchMock.mockResolvedValueOnce(limited(3600)).mockResolvedValueOnce(sse({ choices: [{ delta: { content: "hello" } }] }));
    const reply = await ask();
    expect(reply.content).toBe("hello");
    expect(reply.model).toBe("small");
    expect(sentModels()).toEqual(["big", "small"]);
  });

  it("skips a model that is still resting", async () => {
    fetchMock
      .mockResolvedValueOnce(limited(3600))
      .mockResolvedValueOnce(sse({ choices: [{ delta: { content: "one" } }] }))
      .mockResolvedValueOnce(sse({ choices: [{ delta: { content: "two" } }] }));
    await ask();
    const second = await ask();
    expect(second.model).toBe("small");
    expect(sentModels()).toEqual(["big", "small", "small"]);
  });

  it("waits for a short limit when every model is resting", async () => {
    // each model gets its short wait and is still limited, then both rest
    for (let i = 0; i < 4; i++) fetchMock.mockResolvedValueOnce(limited(0.01));
    fetchMock.mockResolvedValueOnce(sse({ choices: [{ delta: { content: "back" } }] }));
    const reply = await ask();
    expect(reply).toMatchObject({ content: "back", model: "big" });
    expect(sentModels()).toEqual(["big", "big", "small", "small", "big"]);
  });

  it("waits a moment for the first model instead of moving on", async () => {
    fetchMock.mockResolvedValueOnce(limited(0.05)).mockResolvedValueOnce(sse({ choices: [{ delta: { content: "hi" } }] }));
    const reply = await ask();
    expect(reply.model).toBe("big");
    expect(sentModels()).toEqual(["big", "big"]);
  });

  it("gives up with a 429 when every model is out for long", async () => {
    fetchMock.mockResolvedValueOnce(limited(3600)).mockResolvedValueOnce(limited(3600));
    await expect(ask()).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/about 60 more minutes/) });
  });

  it("does not try other models on a bad request", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "bad tools" } }), { status: 400 }));
    await expect(ask()).rejects.toThrow("bad tools");
    expect(sentModels()).toEqual(["big"]);
  });

  it("sends reasoning_effort only to gpt-oss models", async () => {
    vi.stubEnv("GENIE_MODELS", "openai/gpt-oss-120b,qwen/qwen3.8-27b");
    fetchMock.mockResolvedValueOnce(limited(3600)).mockResolvedValueOnce(sse({ choices: [{ delta: { content: "ok" } }] }));
    await ask();
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[0].reasoning_effort).toBe("low");
    expect(bodies[1]).not.toHaveProperty("reasoning_effort");
  });

  it("collects tool calls sent in pieces and reads usage", async () => {
    fetchMock.mockResolvedValueOnce(
      sse(
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "view_cart", arguments: "{" } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] } }] },
        { choices: [], x_groq: { usage: { prompt_tokens: 7, completion_tokens: 3 } } },
      ),
    );
    const reply = await ask();
    expect(reply.toolCalls).toEqual([{ id: "c1", type: "function", function: { name: "view_cart", arguments: "{}" } }]);
    expect(reply.usage).toEqual({ prompt_tokens: 7, completion_tokens: 3 });
  });

  it("throws an error sent inside the stream with its code and model", async () => {
    fetchMock.mockResolvedValueOnce(sse({ error: { message: "Failed to parse tool call", code: "tool_use_failed" } }));
    const err = await ask().catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).toMatchObject({ code: "tool_use_failed", model: "big" });
  });

  it("tries an avoided model last", async () => {
    fetchMock.mockResolvedValueOnce(sse({ choices: [{ delta: { content: "ok" } }] }));
    const reply = await streamChat({ messages: [{ role: "user", content: "hi" }], tools: [], onText: () => {}, avoid: ["big"] });
    expect(reply.model).toBe("small");
  });
});

describe("streamChat deadline", () => {
  beforeEach(() => {
    resetModelRest();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubEnv("GENIE_MODELS", "big,small");
  });

  it("does not wait past the turn's deadline", async () => {
    fetchMock.mockResolvedValueOnce(limited(5)).mockResolvedValueOnce(limited(5));
    const started = Date.now();
    const err = await streamChat({ messages: [], tools: [], onText: () => {}, deadline: Date.now() + 1000 }).catch((e) => e);
    expect(err).toMatchObject({ status: 429 });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("streamChat network errors", () => {
  beforeEach(() => {
    resetModelRest();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubEnv("GENIE_MODELS", "big");
  });

  it("tries a failed connection once more", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(sse({ choices: [{ delta: { content: "ok" } }] }));
    expect((await ask()).content).toBe("ok");
  });

  it("turns a second failure into an LlmError so the user gets the clear message", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const err = await ask().catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).toMatchObject({ code: "network", model: "big" });
  });
});
