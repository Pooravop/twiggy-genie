// One JSON line per tool call, for the Vercel logs and the eval report.
// Only the tool name, user id, result and time. Never the token or the
// arguments, which can hold what the user typed.
export function logToolCall(tool: string, userId: number, result: string, ms: number) {
  if (process.env.TOOL_LOG === "off") return;
  console.info(JSON.stringify({ event: "tool_call", tool, user: userId, result, ms: Math.round(ms) }));
}
