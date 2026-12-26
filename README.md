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
| M4 | Genie agent | Done | Chat on the same MCP tools. Multi-turn edits (make it two, swap for less spicy), one clarifying question, preview then wait for yes, second yes above ₹2000. Runs on Groq's free models with a fallback between three of them, see [Genie](#genie) |
| M5 | Guardrails in code | Done | In the tools: allergen and diet blocks, second yes above ₹2000, injected restaurant text filtered. In Genie: place only after a yes in a later message, one place per message, no yes asked without a real preview, cancel only when asked. Measured by the eval, see below |
| M6 | Evals | Done | `evals/run.ts` runs the sample intents end to end over HTTP and checks the outcome against the dataset. Run 1 on 25 intents: 15 passed. Run 2 after the fixes: 17 of the 21 it got through passed before Groq's daily limit stopped it. 0 constraint violations in both, see [Evals](#evals) |
| G1 | Streaming with tool trace | Done | Replies stream in, each tool call shows as a small row with its arguments and result |
| G2 | Preference memory | Done | The 3 dishes a user orders most (from past orders, not cancelled) go into Genie's prompt, so "my usual" works and an open request can offer it. An "Order my usual" chip shows once there is an order |
| G3 | Live order tracking in chat | Done | Server-sent events from `/api/orders/live`. Each status change shows up as a line in the chat and in the orders panel, no polling. Checked in headless Chrome |
| Bonus | Hinglish | Partial | Genie replies in the language of the latest message, "haan" or "theek hai" count as a yes, "teekha" means spicy in search. Tried live in Hinglish chats. 5 Hinglish eval intents are written (`evals/hinglish.json`) but not run yet, the quota ran out first |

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
| `search_restaurants` | Restaurants in the user's city with matching dishes and ETA. Filters: query, restaurant, cuisine, veg_only, max_price, min_rating, max_eta_minutes, min_spice_level, max_spice_level, exclude_allergens |
| `get_menu` | All dishes of one restaurant with price, diet, allergens and ETA |
| `add_to_cart` | Add a dish, or set its quantity with `mode: "set"` (0 removes it). One restaurant per cart |
| `view_cart` | Current cart, item total and ETA |
| `preview_order` | Prices the cart and returns a `confirmation_id` that is valid for 3 minutes |
| `place_order` | Needs that `confirmation_id`. Totals above Rs 2000 also need `confirm_high_total: true` |
| `track_order` | Status of an order, or the latest one |
| `cancel_order` | Cancel before the kitchen starts cooking |

## Genie

Sign up on the live site and chat. Genie is an MCP client of the same Twiggy server outside clients use, running in memory, so it gets the same tools and refusals. On top of that it has its own rules in code (`src/genie/policy.ts`): `place_order` is only offered in a later message than the preview, after a clear yes, once per message. The full ask or act rule is in [ARCHITECTURE.md](ARCHITECTURE.md#ask-or-act).

Models: `openai/gpt-oss-120b` on Groq (reasoning effort low, temperature 0.2), falling back to `qwen/qwen3.8-27b` and then `openai/gpt-oss-20b`. `GENIE_MODELS` changes the list, and `LLM_BASE_URL` with `LLM_API_KEY` points it at any other OpenAI-compatible API.

Why three models: Groq's free plan gives each model 100 requests a day and 8,000 tokens a minute (read from the response headers on 25 Dec), and qwen at least also has 200,000 tokens a day (from its error on 26 Dec), and in eval run 1 a chat turn used about 6,100 tokens on average (up to 19,200). With one model a busy chat got rate limited after a turn or two. Each model has its own limits, so the fallback gives three times the room. If a model frees up within 10 seconds Genie waits for it, since in the eval a weaker model answering right away did worse than waiting. When every model is busy it shows a clear error and nothing is ordered. On a paid Groq plan `GENIE_MODELS=openai/gpt-oss-120b` would be enough.

I looked at other providers on 25 Dec before settling on this. From what I could find, Gemini's free tier is down to about 20 requests a day on Flash, OpenRouter's free models allow 50 a day, and Cerebras needs a card even for its trial. Three Groq models on the key I already had gave the most room.

Prices if this ran on Groq's paid plan, per million tokens, from console.groq.com/docs/models on 25 Dec: gpt-oss-120b $0.33 in and $0.71 out, gpt-oss-20b $0.17 and $0.36, qwen3.8-27b $0.80 and $4.00. The eval cost below uses these. On the free plan it costs nothing.

## Evals

```
npm run build && npm start        # or point it at the live url
npx tsx evals/run.ts http://localhost:3000 1-25
npx tsx evals/run.ts http://localhost:3000 all evals/hinglish.json
npx tsx evals/report.ts evals/results/<file>.json   # the tables below
```

Each intent gets a fresh user from `/api/eval/token` with the intent's profile, then a real chat through `/api/genie`. The script plays the user: if Genie asks a question it answers "you choose", if Genie shows a preview it says "yes", and if Genie asks for the second yes above ₹2000 it says yes again. Then it reads the cart and orders and checks them against `data/dishes.json` with its own copy of the diet and allergen rules, so a bug in the app can't hide itself.

- Task success: the intent's `expect` was met. A clarifying question when one was expected, a refusal that names the allergen, the second yes above ₹2000, otherwise an order placed after a yes.
- Constraint violations: a dish that breaks the diet or has a banned allergen in the cart or an order, an order over the stated budget, an address that isn't the profile's, an order without a yes, or above ₹2000 without the second yes.
- Latency is per chat turn, measured on the server, and includes waiting for Groq's rate limits.
- Cost uses Groq's paid prices listed above. On the free plan it was $0.

### Run 1 (25 Dec, intents 1 to 25, local production build)

| Metric | Value |
|---|---|
| Intents run | 25 (data/intents.json) |
| Task success | 15 of 25 (60%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 2.44 |
| Chat turns | 43 |
| Latency per turn | avg 20.2 s, median 15.9 s |
| Tokens by model | qwen3.8-27b 105K, gpt-oss-120b 33K, gpt-oss-20b 124K |
| Cost at Groq paid prices | $0.123 total, $0.0049 per intent |

120b ran out of daily requests early, so most turns ran on qwen and gpt-oss-20b. Every intent, with the reason it passed or failed, is in [evals/README.md](evals/README.md). The full transcripts are in `evals/results/2026-12-25-16-35.json`.

### What failed and what I changed

No constraint was broken in any of the 25: no unsafe dish, no order without a yes, nothing over budget. The 10 failures were about getting to an order at all:

- 7 ended with no order. Most were searches that found nothing because the model added filters nothing could match: `cuisine: "Indian"` (only North Indian and South Indian exist), `cuisine: "vegetarian"`, or query words like "light" and "jain food" that no dish name has. Chicken biryani does exist in Mumbai, and jain gluten free dishes exist in every city. I made search match cuisines by word, turn diet words into the veg filter, ignore words like light and lunch, and say which cuisines exist when nothing matches. In the other cases the model asked "shall I add it to your cart?" after the user said "you choose", so the prompt now says adding never needs permission.
- #5 (10 biryanis, above ₹2000): the model asked for the second yes by itself without calling `place_order`, and my code only counted the tool's refusal, so the user would have been asked three times. Both now count.
- #7: a 10 second connection timeout to Groq showed up as "something went wrong on our side". It now gets one retry and then the normal "nothing was ordered" message.
- #10: Hyderabad has no Chinese restaurant at all. The reply was fine but never said the word soy, so the check failed it. The prompt now asks Genie to mention the allergy.
- #20 (a dessert under ₹150 in Mumbai): there is no veg dessert under ₹150 in Mumbai, so not ordering was right. The check can't tell what a dessert is, so it still counts as a fail.

Things the run showed that weren't failures yet: the model guessed dish id D0001 when an old search had been trimmed from the history, and qwen once made up a cart and a total without calling any tool. Both have fixes in code, listed in ARCHITECTURE.md.

### Run 2 (26 Dec, after those fixes)

| Metric | Value |
|---|---|
| Intents run | 21 of 25, stopped by Groq's daily limits |
| Task success | 17 of 21 (81%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 3.62 |
| Chat turns | 40 |
| Latency per turn | avg 21.6 s, median 17.9 s |
| Tokens by model | qwen3.8-27b 102K, gpt-oss-120b 125K, gpt-oss-20b 109K |
| Cost at Groq paid prices | $0.147 total, $0.0070 per intent |

During #21 gpt-oss-120b had used its 100 requests for the day and qwen hit a limit of 200,000 tokens a day, so #21 failed after its preview and 22 to 25 (repeats of 7 to 11 in other cities) didn't run. Of the 10 that failed in run 1, 7 passed now. The four failures:

- #4 ("something nice"): the model searched and picked a Pav Bhaji instead of asking, as it did in an earlier partial run. The prompt rule wasn't enough, so now a message with no food in it gets no tools on its first step. Rerun on the fixed build, #4 passed: "What kind of cuisine or dish are you in the mood for?"
- #5 (10 paneer biryanis in Pune): there is no paneer biryani in Pune, so the model picked Kadai Paneer and quietly made it one instead of ten, which never reached ₹2000. The prompt now says to keep the quantity when swapping. Not rerun yet, no quota left.
- #20: same as run 1, there is no veg dessert under ₹150 in Mumbai.
- #21: the daily limit, as above.

The Hinglish set (`evals/hinglish.json`) hasn't run yet for the same reason. Per intent results are in [evals/README.md](evals/README.md).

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
- 25 Dec, looking for a better LLM API: free tiers got much smaller in late 2026. I found Gemini Flash at about 20 requests a day, OpenRouter's free models at 50, and Cerebras asking for a card even for its trial. Groq's headers showed each model has its own 100 a day, so I kept Groq and made Genie fall back from gpt-oss-120b to qwen3.8-27b to gpt-oss-20b. The client takes any OpenAI-compatible URL, so moving provider is a config change.
- 25 Dec, tokens: a search with no filters came back as 17K characters and was resent on every step of a turn. Genie now asks for 5 results and drops fields the model doesn't use.
- 25 Dec, falling back too fast: in the eval, gpt-oss-120b was limited for one second, qwen took over and answered "I picked 5 Pav Bhaji, Rs 570, should I place it?" without calling a single tool. Genie now waits up to 10 seconds for the better model, and a reply that asks for a yes with no preview behind it goes back to the model.
- 25 Dec, live tracking: I picked server-sent events over WebSockets because updates only go one way and Vercel functions can stream but can't hold a socket. Since status follows the clock, the stream knows when the next change is due and sleeps until then.
- 25 Dec, eval run 1: 15 of 25, no constraint violations. Details and fixes in [Evals](#evals).
- 25 Dec, blank chat page: the page crashed on load with "destroy is not a function". An effect returned the result of `scrollIntoView`, which this Chrome returns as a Promise, and React took it for a cleanup function. I found it by driving the page in headless Chrome.
- 26 Dec, a third limit: run 2 stopped at #21 with every model refusing for 5 to 15 minutes, even with requests and per-minute tokens left. The error body explained it: qwen has 200,000 tokens a day, and the eval had used them. Genie remembers how long each model has to rest, so while all three rested longer than it waits, new turns failed right away without calling Groq. That's right for users (the clear error, nothing ordered), but it means a long day of demos on the free plan can run dry. A paid Groq tier fixes it; until then the three models are the most room I can get.
- 26 Dec, eval run 2: 17 of 21, 0 constraint violations. "Something nice" got acted on again, so asking first is now enforced in code. Details in [Evals](#evals).

## AI usage log

I used Claude Code (Claude Opus) as a pair programmer for this project. I'll keep this updated as I go.

- Planning: I gave it the brief and dataset, and it suggested the stack and the order of work. I picked TypeScript on Vercel over Python on Render because Render's free tier sleeps and the hidden tests could time out on a cold start.
- Code: it wrote first drafts of the schema, seed script, search, auth and cart. I read each piece and ran the tests before committing.
- Genie: it drafted the agent loop, the ordering rules, the streaming client and the chat page. I tested them in real chats with the model and in headless Chrome.
- LLM provider: it searched for free LLM APIs and their limits. The numbers on blogs disagreed with each other, so the limits and prices in this README come from Groq's own response headers and the model pages on console.groq.com, not from those blogs.
- Evals: it wrote the eval script and the checks, and traced each failure in the saved transcripts before changing code. The checks use their own copy of the diet and allergen rules instead of the app's code, so they can catch a bug in it.
- Where the AI got it wrong: the history trimming it suggested broke placing orders, and the chat page it wrote crashed in Chrome because an effect returned a Promise. Both are in the list above with the fixes. The Groq rate limits only showed up when I tried it for real. Its first version of the eval treated the model asking for the second yes on its own as a failure, when it was the app that was wrong.
