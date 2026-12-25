# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat.

Built for India AI Open Round 2 (AI Engineer, Build track).

Live: https://twiggy-genie-poorav.vercel.app (MCP endpoint: https://twiggy-genie-poorav.vercel.app/mcp)

## Status

Updated as things land. This is what is in the code today, not the plan.

| | Feature | Status | Notes |
|---|---|---|---|
| M1 | Auth and profile | Done | Signup and login pages, profile with address, diet, allergens and budget. Carts, orders and chats belong to one user, with tests for isolation |
| M2 | Commerce API | Done | Search filters, ETA, menus, one-restaurant carts, order lifecycle from a simulator, closed restaurants refused |
| M3 | MCP server | Done | 8 tools with zod input and output schemas, bearer token per user, tried live from MCP Inspector. `place_order` needs a valid unexpired confirmation id |
| M4 | Genie agent | Done | Chat on the same MCP tools. Tried by hand with the real model: multi-turn edits (make it two, swap for less spicy), one clarifying question, preview then wait for yes, second yes above ₹2000. On Groq's free tier it gets rate limited after a turn or two, see below |
| M5 | Guardrails in code | Done | In the tools: allergen and diet blocks, second yes above ₹2000, injected restaurant text filtered. In Genie: place only after a yes in a later message, one place per message, cancel only when asked. Not yet measured by evals |
| M6 | Evals | Not done | Needs M4 |
| G1 | Streaming with tool trace | Done | Replies stream in, each tool call shows as a small row with its arguments and result |
| G2 | Preference memory | Not done | |
| G3 | Live order tracking in chat | Not done | The side panel refreshes order status every 15 s while an order is on its way. That is polling, not a push into the chat |
| Bonus | Hinglish | Partial | Genie is told to reply in the language of the latest message, and "haan" or "theek hai" count as a yes. Not evaluated yet |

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

## Genie

Sign up on the live site and chat. Genie is an MCP client of the same Twiggy server outside clients use, running in memory, so it gets the same tools and refusals. On top of that it has its own rules in code (`src/genie/policy.ts`): `place_order` is only offered in a later message than the preview, after a clear yes, once per message. The full ask or act rule is in [ARCHITECTURE.md](ARCHITECTURE.md#ask-or-act).

Model: `openai/gpt-oss-120b` on Groq, reasoning effort low, temperature 0.2. Set `GENIE_MODEL` to try another one.

Rate limits: the free Groq tier gives this model 8,000 tokens per minute and 100 requests per day (read from Groq's response headers on 25 Dec). In my test chats one Genie turn took 1 to 4 model calls and about 1,300 to 12,000 tokens, so on the free tier it handles about one turn a minute. When Groq says the limit frees up within 20 seconds Genie waits once, otherwise it shows a clear error and nothing is ordered.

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

- 25 Dec, no agent framework: I called Groq's chat API directly instead of adding the Vercel AI SDK. The versions on npm were newer than anything I knew, and the ordering rules have to sit exactly where tools get offered to the model, so I wanted that loop in plain code I can read.
- 25 Dec, free tier limits: the first real chat worked, the next four messages failed with 429. Groq's headers showed 8,000 tokens per minute and 100 requests a day for gpt-oss-120b. I made Genie keep big search and menu results only for the current turn, and wait once when the limit resets soon. That helps but doesn't fix it; the real fix is a paid Groq tier.
- 25 Dec, the model's own mistakes: it turned a UTC delivery time into "11:44 PM" when the order was due at 5:13 pm IST, it wrote broken tool call JSON a few times, it returned empty replies, and it used a `max_spice_level` argument that didn't exist. Each one has a fix in code now, listed in ARCHITECTURE.md.
- 25 Dec, trimming broke placing: after I trimmed old tool results to save tokens, every "yes" made the model preview again, and since a preview in the same message hides `place_order`, nothing could ever be placed. I found it in a real chat. Previews are kept now, and on a yes Genie tells the model which preview it was for. There's a test for it.
- 25 Dec, a yes to a preview nobody saw: in a live test the model called `preview_order`, then hit the rate limit before it could show the preview. My next "haan, order kar do" placed the order anyway, since the rule only checked that a preview existed. Now a preview only counts once Genie's reply after it reached the user, and a failed reply doesn't count. There's a test that fails the model right after the preview.
- 25 Dec, blank chat page: the page crashed on load with "destroy is not a function". An effect returned the result of `scrollIntoView`, which this Chrome returns as a Promise, and React took it for a cleanup function. I found it by driving the page in headless Chrome.

## AI usage log

I used Claude Code (Claude Opus) as a pair programmer for this project. I'll keep this updated as I go.

- Planning: I gave it the brief and dataset, and it suggested the stack and the order of work. I picked TypeScript on Vercel over Python on Render because Render's free tier sleeps and the hidden tests could time out on a cold start.
- Code: it wrote first drafts of the schema, seed script, search, auth and cart. I read each piece and ran the tests before committing.
- Genie: it drafted the agent loop, the ordering rules, the streaming client and the chat page. I tested them in real chats with the model and in headless Chrome.
- Where the AI got it wrong: the history trimming it suggested broke placing orders, and the chat page it wrote crashed in Chrome because an effect returned a Promise. Both are in the list above with the fixes. The Groq rate limits only showed up when I tried it for real.
