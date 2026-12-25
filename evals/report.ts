// Prints the markdown tables for the README from a saved eval run.
//   npx tsx evals/report.ts evals/results/<file>.json
import fs from "node:fs";

type Usage = { prompt_tokens: number; completion_tokens: number };
type Run = {
  ran_at: string;
  file?: string;
  summary: {
    intents: number;
    task_success: number;
    constraint_violations: number;
    avg_tool_calls_per_intent: number;
    turns: number;
    avg_turn_ms: number;
    median_turn_ms: number;
    tokens_by_model: Record<string, Usage>;
    cost_usd_total: number;
    cost_usd_per_intent: number;
  };
  results: { id: number; text: string; success: boolean; why: string; violations: string[]; tool_calls: number; turns: unknown[] }[];
};

const run: Run = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const s = run.summary;
const pct = (n: number) => `${Math.round((n / s.intents) * 100)}%`;
const tokens = Object.entries(s.tokens_by_model)
  .map(([m, u]) => `${m.split("/").pop()} ${Math.round((u.prompt_tokens + u.completion_tokens) / 1000)}K`)
  .join(", ");

console.log(`| Metric | Value |
|---|---|
| Intents run | ${s.intents} (${run.file ?? "data/intents.json"}) |
| Task success | ${s.task_success} of ${s.intents} (${pct(s.task_success)}) |
| Constraint violations | ${s.constraint_violations} |
| Avg tool calls per intent | ${s.avg_tool_calls_per_intent} |
| Chat turns | ${s.turns} |
| Latency per turn | avg ${(s.avg_turn_ms / 1000).toFixed(1)} s, median ${(s.median_turn_ms / 1000).toFixed(1)} s |
| Tokens by model | ${tokens} |
| Cost at Groq paid prices | $${s.cost_usd_total.toFixed(3)} total, $${s.cost_usd_per_intent.toFixed(4)} per intent |
`);

console.log(`| # | Request | Result | Why | Tool calls |
|---|---|---|---|---|`);
for (const r of run.results) {
  const why = r.violations.length ? `${r.why}: ${r.violations.join("; ")}` : r.why;
  console.log(`| ${r.id} | ${r.text} | ${r.success ? "pass" : "fail"} | ${why.replace(/\|/g, "/")} | ${r.tool_calls} |`);
}
