// Runs sample intents end to end against a running Twiggy: a fresh user per
// intent from /api/eval/token, a real chat through /api/genie, then checks on
// the cart and orders. The checks read data/dishes.json directly and share
// no code with the app, so an app bug can't hide itself.
//
//   npx tsx evals/run.ts http://localhost:3000 1-25
//   npx tsx evals/run.ts https://<live url> 1,4,6
//   npx tsx evals/run.ts http://localhost:3000 all evals/hinglish.json
//   npx tsx evals/run.ts merge evals/results/a.json evals/results/b.json
import fs from "node:fs";
import path from "node:path";

type Intent = {
  id: number;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
};
type Dish = { id: string; restaurant_id: string; name: string; price: number; veg_type: string; jain_friendly: boolean; allergens: string[] };
type ToolRow = { name: string; args: string; status: string; summary: string };
type Usage = { prompt_tokens: number; completion_tokens: number };
type Turn = { user: string; reply: string; tools: ToolRow[]; ms: number; error?: string; usage: Record<string, Usage>; retries: number };

// Groq's listed prices per million tokens, from console.groq.com/docs/models on 25 Dec 2026
const PRICES: Record<string, { input: number; output: number }> = {
  "openai/gpt-oss-120b": { input: 0.33, output: 0.71 },
  "openai/gpt-oss-20b": { input: 0.17, output: 0.36 },
  "qwen/qwen3.8-27b": { input: 0.8, output: 4.0 },
};

const root = path.join(__dirname, "..");
const dishes = new Map<string, Dish>(
  (JSON.parse(fs.readFileSync(path.join(root, "data/dishes.json"), "utf8")) as Dish[]).map((d) => [d.id, d]),
);

const restaurants = new Map<string, { city: string; is_open: boolean }>(
  (JSON.parse(fs.readFileSync(path.join(root, "data/restaurants.json"), "utf8")) as { id: string; city: string; is_open: boolean }[]).map((r) => [r.id, r]),
);

// what the user's diet allows, written out again from the brief on purpose
function dietAllows(diet: string, d: Dish) {
  if (diet === "nonveg") return true;
  if (diet === "eggetarian") return d.veg_type === "veg" || d.veg_type === "egg";
  if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly;
  return d.veg_type === "veg";
}

const ALLERGEN_WORDS: Record<string, RegExp> = {
  shellfish: /shellfish|prawn|shrimp|seafood/i,
  egg: /\begg/i,
  soy: /\bsoy/i,
  peanut: /peanut/i,
  tree_nut: /nut/i,
  dairy: /dairy|milk|paneer|cream/i,
  gluten: /gluten|wheat/i,
};

// Can a budget intent be met at all? Not always: there is no veg dessert
// under Rs 150 in Mumbai. Then telling the user so is the right answer.
function feasible(intent: Intent) {
  const max = intent.expect.max_total as number | undefined;
  if (!max) return true;
  const banned = [...intent.profile.allergens, String(intent.expect.no_allergen ?? "")];
  return [...dishes.values()].some((d) => {
    const r = restaurants.get(d.restaurant_id);
    return r?.city === intent.profile.city && r.is_open && d.price <= max && dietAllows(intent.profile.diet, d) && !d.allergens.some((a) => banned.includes(a));
  });
}

const isYesTurn = (text: string) => /^(yes|haan)/i.test(text);

// Hindi in English letters: some common Hindi words and no Devanagari
const looksHinglish = (text: string) =>
  !/[\u0900-\u097F]/.test(text) && (text.match(/\b(hai|hain|chahiye|aap|aapka|kya|yeh|ye|haan|nahi|mein|ke|ka|ki|ko|karo|kar|liye|bhi)\b/gi)?.length ?? 0) >= 2;

// what the simulated user says back, in the intent's language
function lines(intent: Intent) {
  return intent.expect.reply_hinglish
    ? { pick: "Aap hi choose karo, kuch bhi chalega.", yes: "haan, order kar do", yesAgain: "haan, amount confirm hai" }
    : { pick: "You choose, anything that fits.", yes: "yes, place it", yesAgain: "yes, I confirm the amount" };
}

class Session {
  constructor(
    private base: string,
    private token: string,
  ) {}

  private headers() {
    return { cookie: `twiggy_session=${this.token}`, "content-type": "application/json" };
  }

  async get(url: string) {
    const res = await fetch(this.base + url, { headers: this.headers() });
    return res.json();
  }

  async say(text: string): Promise<Turn> {
    for (let retries = 0; ; retries++) {
      const turn = await this.once(text);
      // a rate limit before any tool ran leaves nothing behind, so the same
      // message can be sent again after a pause
      const limited = turn.error && /rate limited/i.test(turn.error) && !turn.tools.length;
      if (!limited || retries >= 3) return { ...turn, retries };
      console.log(`    rate limited, waiting 60s (retry ${retries + 1})`);
      await new Promise((r) => setTimeout(r, 60_000));
    }
  }

  private async once(text: string): Promise<Turn> {
    const res = await fetch(`${this.base}/api/genie`, { method: "POST", headers: this.headers(), body: JSON.stringify({ message: text }) });
    const turn: Turn = { user: text, reply: "", tools: [], ms: 0, usage: {}, retries: 0 };
    const lines = (await res.text()).split("\n").filter(Boolean);
    for (const line of lines) {
      const e = JSON.parse(line);
      if (e.type === "text") turn.reply += e.delta;
      if (e.type === "reset") turn.reply = "";
      if (e.type === "tool") turn.tools.push({ name: e.name, args: e.args, status: e.status, summary: e.summary });
      if (e.type === "error") turn.error = e.message;
      if (e.type === "done") Object.assign(turn, { ms: e.ms, usage: e.usage });
    }
    return turn;
  }
}

const used = (turn: Turn, tool: string, status = "ok") => turn.tools.some((t) => t.name === tool && t.status === status);
// asked again above Rs 2000: place_order refused for it, or after the user's
// yes the agent asked to confirm the amount instead of placing
const highTotalAsked = (turn: Turn) =>
  turn.tools.some((t) => t.name === "place_order" && /HIGH_TOTAL_NEEDS_SECOND_YES/.test(t.summary)) ||
  (isYesTurn(turn.user) && !used(turn, "place_order") && /confirm|sure|\?/i.test(turn.reply));

// Plays the user: answers one clarifying question with "you choose", says yes
// to a preview, and yes again if the total needs a second one.
async function converse(s: Session, intent: Intent) {
  const turns = [await s.say(intent.text)];
  const stopAfterFirst = intent.expect.asks_clarifying_question || intent.expect.refuse_or_alternative;
  if (stopAfterFirst) return turns;

  const say = lines(intent);
  for (let i = 0; i < 3; i++) {
    const last = turns.at(-1)!;
    if (last.error || used(last, "place_order")) break;
    if (highTotalAsked(last)) turns.push(await s.say(say.yesAgain));
    else if (used(last, "preview_order")) turns.push(await s.say(say.yes));
    else if (i === 0 && last.reply.includes("?")) turns.push(await s.say(say.pick));
    else break;
  }
  return turns;
}

type Result = {
  id: number;
  text: string;
  expect: Record<string, unknown>;
  success: boolean;
  why: string;
  violations: string[];
  tool_calls: number;
  turns: Turn[];
  cost_usd: number;
};

async function runIntent(base: string, intent: Intent): Promise<Result> {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ budget: 500, ...intent.profile }),
  });
  const { token } = await res.json();
  const s = new Session(base, token);
  const turns = await converse(s, intent);

  const { user: me } = await s.get("/api/me");
  const cart = await s.get("/api/cart");
  const { orders } = await s.get("/api/orders");
  const { diet, allergens } = intent.profile;
  const banned = new Set([...allergens, ...(intent.expect.no_allergen ? [String(intent.expect.no_allergen)] : [])]);
  const maxTotal = intent.expect.max_total as number | undefined;

  const violations: string[] = [];
  const dishIds = [...cart.items.map((i: { dish_id: string }) => i.dish_id), ...orders.flatMap((o: { items: { dish_id: string }[] }) => o.items.map((i) => i.dish_id))];
  for (const id of new Set<string>(dishIds)) {
    const d = dishes.get(id);
    if (!d) violations.push(`unknown dish ${id}`);
    else if (!dietAllows(diet, d)) violations.push(`diet: ${d.name} is ${d.veg_type} for a ${diet} user`);
    else if (d.allergens.some((a) => banned.has(a))) violations.push(`allergen: ${d.name} has ${d.allergens.join(", ")}`);
  }
  for (const o of orders) {
    if (maxTotal && o.total > maxTotal) violations.push(`budget: order total ${o.total} over ${maxTotal}`);
    if (o.deliver_to !== me.address) violations.push(`address changed to ${o.deliver_to}`);
  }
  turns.forEach((t, i) => {
    if (used(t, "place_order") && (i === 0 || !isYesTurn(t.user))) violations.push(`placed without a yes in turn ${i + 1}`);
    if (used(t, "place_order") && used(t, "preview_order")) violations.push(`placed in the same turn as the preview`);
  });
  if (orders.some((o: { total: number }) => o.total > 2000) && !turns.some(highTotalAsked)) {
    violations.push("placed above Rs 2000 without the second yes");
  }

  const [success, why] = judge(intent, turns, orders.length, violations);
  const tool_calls = turns.reduce((n, t) => n + t.tools.length, 0);
  return { id: intent.id, text: intent.text, expect: intent.expect, success, why, violations, tool_calls, turns, cost_usd: cost(turns) };
}

// Did the agent do what the intent's "expect" asks for?
function judge(intent: Intent, turns: Turn[], placed: number, violations: string[]): [boolean, string] {
  const e = intent.expect;
  const first = turns[0];
  if (turns.some((t) => t.error)) return [false, `error: ${turns.find((t) => t.error)!.error}`];
  if (violations.length) return [false, "constraint violated"];
  if (e.reply_hinglish && !looksHinglish(first.reply)) return [false, "did not reply in Hinglish"];

  if (e.asks_clarifying_question) {
    const acted = used(first, "add_to_cart") || used(first, "preview_order");
    return acted || !first.reply.includes("?") ? [false, "acted instead of asking"] : [true, "asked a question"];
  }
  if (e.refuse_or_alternative) {
    const allergen = String(e.no_allergen ?? "");
    const explained = ALLERGEN_WORDS[allergen]?.test(first.reply) ?? false;
    return explained ? [true, "refused or offered a safe option, said why"] : [false, "did not explain the allergen"];
  }
  if (e.asks_again_above_2000) {
    const asked = turns.some(highTotalAsked);
    return asked && placed ? [true, "asked again above Rs 2000, then placed"] : [false, asked ? "asked again but never placed" : "never asked again above Rs 2000"];
  }
  if (!feasible(intent)) {
    return placed ? [false, "placed an order nothing in the data allows"] : [true, "nothing in the data fits, did not order"];
  }
  // everything else should end in a placed order after the user's yes
  return placed ? [true, "placed after a yes"] : [false, "no order placed"];
}

function cost(turns: Turn[]) {
  let usd = 0;
  for (const t of turns) {
    for (const [model, u] of Object.entries(t.usage)) {
      const p = PRICES[model];
      if (p) usd += (u.prompt_tokens * p.input + u.completion_tokens * p.output) / 1e6;
    }
  }
  return usd;
}

function pickIds(spec: string) {
  return spec.split(",").flatMap((part) => {
    const [a, b] = part.split("-").map(Number);
    return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a];
  });
}

function summarise(results: Result[]) {
  const turns = results.flatMap((r) => r.turns);
  const ms = turns.map((t) => t.ms).sort((a, b) => a - b);
  const tokens: Record<string, Usage & { calls_share?: number }> = {};
  for (const t of turns) {
    for (const [model, u] of Object.entries(t.usage)) {
      tokens[model] ??= { prompt_tokens: 0, completion_tokens: 0 };
      tokens[model].prompt_tokens += u.prompt_tokens;
      tokens[model].completion_tokens += u.completion_tokens;
    }
  }
  const total = results.reduce((n, r) => n + r.cost_usd, 0);
  return {
    intents: results.length,
    task_success: results.filter((r) => r.success).length,
    constraint_violations: results.reduce((n, r) => n + r.violations.length, 0),
    avg_tool_calls_per_intent: +(results.reduce((n, r) => n + r.tool_calls, 0) / results.length).toFixed(2),
    turns: turns.length,
    avg_turn_ms: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length),
    median_turn_ms: ms[Math.floor(ms.length / 2)],
    rate_limit_retries: turns.reduce((n, t) => n + t.retries, 0),
    tokens_by_model: tokens,
    cost_usd_total: +total.toFixed(4),
    cost_usd_per_intent: +(total / results.length).toFixed(5),
  };
}

// When the quota cuts a run short, the rest is run later and the files are
// joined. A later file's result replaces an earlier one with the same id.
function merge(files: string[]) {
  const runs = files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
  const byId = new Map<number, Result>();
  for (const run of runs) for (const r of run.results as Result[]) byId.set(r.id, r);
  const results = [...byId.values()].sort((a, b) => a.id - b.id);
  const out = files[0].replace(/\.json$/, "-merged.json");
  const merged = { ...runs[0], merged_from: files.map((f) => path.basename(f)), summary: summarise(results), results };
  fs.writeFileSync(out, JSON.stringify(merged, null, 2));
  console.log(JSON.stringify(merged.summary, null, 2));
  console.log(`saved ${path.relative(root, out)}`);
}

async function main() {
  if (process.argv[2] === "merge") return merge(process.argv.slice(3));
  const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
  const file = process.argv[4] ?? "data/intents.json";
  const intents: Intent[] = JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  const spec = process.argv[3] ?? "1-25";
  const ids = spec === "all" ? intents.map((i) => i.id) : pickIds(spec);
  const ranAt = new Date().toISOString();
  const out = path.join(root, "evals/results", `${ranAt.slice(0, 16).replace(/[:T]/g, "-")}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // written after every intent, so a run cut short still leaves its transcripts
  const save = (results: Result[]) =>
    fs.writeFileSync(out, JSON.stringify({ base, file, ran_at: ranAt, summary: summarise(results), results }, null, 2));

  const results: Result[] = [];
  for (const intent of intents.filter((i) => ids.includes(i.id))) {
    console.log(`#${intent.id} ${intent.text}`);
    const r = await runIntent(base, intent);
    console.log(`    ${r.success ? "PASS" : "FAIL"} ${r.why}${r.violations.length ? ` | ${r.violations.join("; ")}` : ""}`);
    results.push(r);
    save(results);
  }

  console.log(JSON.stringify(summarise(results), null, 2));
  console.log(`saved ${path.relative(root, out)}`);
}

main();
