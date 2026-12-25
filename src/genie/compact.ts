// Search and menu results are resent to the model on every step of a turn,
// and the 8K tokens a minute limit is what we hit first. These fields don't
// help the model pick a dish (dishes are already filtered for the profile and
// carry their own delivery ETA), so Genie leaves them out. Outside MCP
// clients still get the full result.
const DROP = new Set(["city", "price_band", "distance_km", "travel_minutes", "jain_friendly", "prep_minutes"]);
const COMPACT_TOOLS = new Set(["search_restaurants", "get_menu"]);

export function compactResult(tool: string, text: string) {
  if (!COMPACT_TOOLS.has(tool)) return text;
  try {
    return JSON.stringify(JSON.parse(text), (key, value) => (DROP.has(key) ? undefined : value));
  } catch {
    // refusals come back as plain text
    return text;
  }
}

// Five restaurants with three dishes each is plenty to choose from in a chat.
// The tool's own default (8) stays for outside clients.
export function smallerSearch(tool: string, args: Record<string, unknown>) {
  return tool === "search_restaurants" && args.limit === undefined ? { ...args, limit: 5 } : args;
}
