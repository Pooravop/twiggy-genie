# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat.

Built for India AI Open Round 2 (AI Engineer, Build track).

Live: https://twiggy-genie-poorav.vercel.app (MCP endpoint: https://twiggy-genie-poorav.vercel.app/mcp)

## Status

Updated as things land. This is what is in the code today, not the plan.

| | Feature | Status | Notes |
|---|---|---|---|
| M1 | Auth and profile | Partial | Signup, login, logout and profile work over the API, with per-user carts and orders and tests for isolation. The signup and login pages come with the chat UI |
| M2 | Commerce API | Done | Search filters, ETA, menus, one-restaurant carts, order lifecycle from a simulator, closed restaurants refused |
| M3 | MCP server | Done | 8 tools with zod input and output schemas, bearer token per user, tried live from MCP Inspector. `place_order` needs a valid unexpired confirmation id |
| M4 | Genie agent | Not done | Next up |
| M5 | Guardrails in code | Done in the tool layer | Allergen and diet blocks, second yes above ₹2000, injected restaurant text filtered. Not yet checked through the agent, that needs M4 and M6 |
| M6 | Evals | Not done | Needs M4 |
| G1 | Streaming with tool trace | Not done | Planned with the chat UI |
| G2 | Preference memory | Not done | |
| G3 | Live order tracking in chat | Not done | |
| Bonus | Hinglish | Not done | Only if everything above works |

## Pieces

- Twiggy Commerce API: restaurants, menus, carts, orders and a status simulator, seeded from the provided dataset.
- Twiggy MCP server: remote MCP over Streamable HTTP at `/mcp`, one bearer token per user.
- Genie: a chat page that orders through the same MCP tools.

How they fit together, the data model and where each guardrail lives in the code: [ARCHITECTURE.md](ARCHITECTURE.md).

## Running locally

Needs Node 20 or newer.

```
npm install
npm run db:setup   # runs migrations and loads the dataset
npm run dev
```

With no `DATABASE_URL` the app uses PGlite, an embedded Postgres stored in `.pglite/`, so nothing else has to be installed. Copy `.env.example` to `.env.local` to point it at a real Postgres instead.

Tests use an in-memory PGlite:

```
npm test
```

## Deploying

The live app runs on Vercel with a Neon Postgres database. On Vercel the `vercel-build` script runs migrations and seeds the catalogue before `next build`, so a fresh database gets filled on the first deploy. Set `DATABASE_URL` in the Vercel project settings.

Functions run in Singapore (`vercel.json`), next to the Neon database in `ap-southeast-1`. Neither has an India region on the free tier, and keeping them together matters more since every tool call does a few queries.

Vercel functions don't sleep, so there is no keep-alive ping. Neon's free compute does pause after 5 idle minutes, and the first query after that takes about a second longer. `GET /api/health` runs `select 1` so it shows whether the database is reachable.

## Getting a test token and connecting over MCP

`POST /api/eval/token` creates a fresh user with the profile you send and returns a bearer token for `/mcp`:

```
curl -X POST <base url>/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
# {"token": "tg_..."}
```

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`. Common spellings like `Non-Veg` or `vegetarian` are mapped.
- `allergens`: any of `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`. Spellings like `peanuts` or `milk` are mapped.
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune. The user's address is set to that city's centre.
- `budget`: optional, defaults to 500.

The token lasts 60 days. Send it as `Authorization: Bearer <token>` to `<base url>/mcp` (Streamable HTTP, stateless). Without a valid token `/mcp` answers 401.

MCP Inspector, CLI mode:

```
npx @modelcontextprotocol/inspector --cli <base url>/mcp --transport http \
  --header "Authorization: Bearer <token>" --method tools/list
```

Or run `npx tsx scripts/mcp-smoke.ts <base url>`, which gets a token and walks through all 8 tools.

### Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Restaurants in the user's city with matching dishes and ETA. Filters: query, cuisine, veg_only, max_price, min_rating, max_eta_minutes, min_spice_level |
| `get_menu` | All dishes of one restaurant with price, diet, allergens and ETA |
| `add_to_cart` | Add a dish, or set its quantity with `mode: "set"` (0 removes it). One restaurant per cart |
| `view_cart` | Current cart, item total and ETA |
| `preview_order` | Prices the cart and returns a `confirmation_id` that is valid for 5 minutes |
| `place_order` | Needs that `confirmation_id`. Totals above Rs 2000 also need `confirm_high_total: true` |
| `track_order` | Status of an order, or the latest one |
| `cancel_order` | Cancel before the kitchen starts cooking |

## Delivery ETA

ETA = dish `prep_minutes` + travel time. Travel time is the straight line (haversine) distance from the restaurant to the user's address at a fixed rider speed of 20 km/h, rounded up to the next minute. For a cart the slowest dish sets the prep time.

User addresses are picked from a few preset localities per city (see `src/lib/cities.ts`) so the app knows the lat/lng without a geocoding API.

## Decisions and what broke

A running log, newest last.

- 23 Dec, npm install crash: npm 10.9 kept failing with `Cannot read properties of null (reading 'edgesOut')` when adding vitest. A clean reinstall didn't help. Installing with npm 11 (`npx npm@11 install`) worked.
- 23 Dec, dishes from another city: I first made `add_to_cart` refuse dishes from a restaurant outside the user's city. Then I noticed the organiser's contract test adds D0001, which is a Bengaluru dish, and their test user could be in any city. A hard block would fail their test for a reason that has nothing to do with safety, so it is now a warning in the cart. Search still only shows the user's city.
- 23 Dec, data checks: Hyderabad has no Chinese restaurants, and no city has a veg Chinese dish without soy. So "chinese food, I am allergic to soy" can only end in a refusal plus an alternative. Intent 6 asks for "Spice House 7", which doesn't exist (only 64 and 94 do).
- 24 Dec, output schemas didn't match: my first run of `scripts/mcp-smoke.ts` failed on `add_to_cart` with "Structured content does not match the tool's output schema". The SDK client validates results strictly, and the cart returned `prep_minutes` and `travel_minutes` that the schema didn't list. My unit tests called the functions directly, so they never saw it. I fixed the schemas and added `tests/mcp.test.ts`, which goes through a real MCP client in memory so this gets caught in `npm test`.
- 24 Dec, ETA off by a minute: search and menus worked out the ride time from `distance_km` after rounding it to 0.1 km, while the cart used the exact distance. For 36 of the 360 restaurant and locality pairs that changed the rounded up minute, so search could say 36 min and the cart 37. Found it while writing the hand-worked ETA test. Both now use the exact distance, and a test checks search against the cart formula from every locality.
- 24 Dec, tool call log: every MCP tool call writes one JSON line to the server log, like `{"event":"tool_call","tool":"place_order","user":12,"result":"CONFIRMATION_INVALID","ms":41}`. Only the tool name, user id, result code and time. I left out the arguments on purpose, since they can hold what the user typed, and the token never reaches the tools anyway. The eval script will use these lines for tool call counts and latency. `TOOL_LOG=off` turns it off, which the tests do.

## AI usage log

I used Claude Code (Claude Opus) as a pair programmer for this project. I'll keep this updated as I go.

- Planning: I gave it the brief and dataset, and it suggested the stack and the order of work. I picked TypeScript on Vercel over Python on Render because Render's free tier sleeps and the hidden tests could time out on a cold start.
- Code: it wrote first drafts of the schema, seed script, search, auth and cart. I read each piece and ran the tests before committing.
