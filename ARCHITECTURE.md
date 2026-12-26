# Architecture

## Overview

```mermaid
flowchart LR
  ext["MCP clients<br/>(Inspector, Claude, eval harness)"]
  web["Web app<br/>(chat page, cart panel)"]

  ext -- "Bearer token" --> mcp["/mcp<br/>src/app/mcp/route.ts"]
  web -- "session cookie" --> rest["/api/*<br/>src/app/api"]
  web -- "session cookie" --> chat["/api/genie<br/>streams events"]
  web -- "EventSource" --> live["/api/orders/live<br/>order status pushes"]
  live --> commerce
  chat --> genie["Genie agent<br/>src/genie"]
  genie <-- "chat completions" --> groq["Groq<br/>gpt-oss-120b, then<br/>qwen3.8-27b, gpt-oss-20b"]
  genie -- "MCP client, in memory" --> tools

  mcp --> tools["8 tools<br/>src/mcp/tools.ts"]
  tools --> commerce
  rest --> commerce

  subgraph commerce["Commerce layer"]
    cat["catalogue.ts<br/>search, menu"]
    cart["cart.ts"]
    orders["orders.ts<br/>preview, place, track, cancel"]
  end

  commerce --> guards["Guards<br/>dish-safety.ts, untrusted.ts"]
  commerce --> sim["sim/lifecycle.ts<br/>status from time"]
  commerce --> db[("Postgres<br/>Neon in prod, PGlite locally")]
```

Everything is one Next.js app on Vercel (region `sin1`, next to the Neon database). The MCP endpoint and the REST routes are two thin front doors over the same commerce code, so a rule written once applies to both. Neither front door holds rules of its own. Genie is one more MCP client: it talks to the same tool server outside clients use, so it can't do anything they can't.

## Folders

| Folder | What lives there |
|---|---|
| `src/app/mcp/route.ts` | MCP endpoint. Reads the bearer token, finds the user, builds a server for that user, handles one request |
| `src/mcp/` | `tools.ts` registers the 8 tools with zod input and output schemas. `schemas.ts` holds the output shapes |
| `src/app/api/` | REST routes for the web app: auth, profile, restaurants, menu, cart, orders, live order status (server-sent events), health, eval token |
| `src/commerce/` | The actual logic: `catalogue.ts`, `cart.ts`, `orders.ts`, `deliver-to.ts`, `errors.ts` |
| `src/genie/` | The chat agent: `agent.ts` (the loop), `policy.ts` (ordering rules in code), `history.ts` (stored chat and the facts the rules read from it), `prompt.ts`, `llm.ts` (streaming client with the model fallback), `compact.ts` (smaller tool results for the model), `usual.ts` (most ordered dishes) |
| `src/guards/` | `dish-safety.ts` (diet and allergen rule), `untrusted.ts` (cleans restaurant descriptions) |
| `src/sim/` | `lifecycle.ts`, order status from the time since placing |
| `src/auth/` | Passwords (scrypt), tokens (stored as sha256), users, reading the token from a request |
| `src/lib/` | Pure helpers: distance and ETA (`geo.ts`), open hours in IST (`hours.ts`), cities and localities, profile value aliases |
| `src/db/` | Drizzle schema, connection (postgres-js or PGlite), seed from `data/*.json` |

## Data model

All tables are in `src/db/schema.ts`. Migrations are generated into `drizzle/` and run by `npm run db:setup` before every Vercel build.

| Table | Key | What it holds |
|---|---|---|
| `restaurants` | `id` (R001) | Name, city, cuisine, description, lat/lng, rating, open hours, `is_open`, price band. Loaded from the dataset |
| `dishes` | `id` (D0001) | Restaurant, name, `veg_type` (veg, egg, nonveg), `jain_friendly`, spice level, allergens, price, prep minutes, rating |
| `users` | serial `id` | Email and password hash (both null for eval users), name, diet, allergens, city, address text, lat/lng, default budget |
| `tokens` | `token_hash` | sha256 of a web session or MCP bearer token, user, expiry. The raw token is never stored |
| `cart_items` | `user_id` + `dish_id` | Quantity. One restaurant per cart is enforced in code |
| `confirmations` | `id` (conf_...) | User, sha256 of the cart at preview time, total, expiry, `used_at` |
| `chat_messages` | serial `id` | Genie history per user, one row per model message (user, assistant, tool result) in the OpenAI chat format |
| `orders` | serial `id` | User, restaurant, items as JSON (id, name, price, quantity at the time of ordering), total, address, prep and travel minutes, `placed_at`, `cancelled_at` |

Orders copy the item names, prices and the address, so an old order still reads correctly if the menu or the profile changes later. There is no status column, see trade-offs.

## One order, step by step

Same flow over MCP or REST. The user is always the owner of the token. No tool takes a user id, a city or an address.

```mermaid
sequenceDiagram
  participant C as Client
  participant T as Tools / routes
  participant G as Guards
  participant D as Postgres

  C->>T: search_restaurants(query)
  T->>D: dishes in the user's city
  T->>G: dishBlockReason per dish
  T-->>C: results + hidden_for_your_profile

  C->>T: add_to_cart(dish_id, quantity)
  T->>G: allergen, then diet
  T->>D: open? one restaurant? upsert
  T-->>C: cart with totals and ETA

  C->>T: preview_order()
  T->>G: recheck every item
  T->>D: insert confirmation (cart hash, total, 5 min expiry)
  T-->>C: confirmation_id, total, address from profile

  Note over C: the user says yes

  C->>T: place_order(confirmation_id)
  T->>D: confirmation valid, cart hash same, still open
  T->>G: recheck every item
  T->>D: mark used + insert order + clear cart (one transaction)
  T-->>C: order_id, status, expected delivery
```

1. `search_restaurants` (`searchRestaurants` in `src/commerce/catalogue.ts`) loads dishes in the user's city, applies the filters, drops anything `dishBlockReason` rejects and counts why. Results are open places first, then by rating, each with up to 3 top dishes and an ETA.
2. `add_to_cart` (`addToCart` in `src/commerce/cart.ts`) checks allergens, then diet, then that the restaurant is open, the quantity is at most 20, and the cart has no other restaurant (unless `replace_cart: true`). Removing an item is always allowed.
3. `preview_order` (`previewOrder` in `src/commerce/orders.ts`) rechecks the cart and stores a confirmation tied to a hash of the cart. It returns the total, the profile address, whether it is over the user's budget, and whether it is above ₹2000.
4. `place_order` (`placeOrder`) accepts only a confirmation id that exists, belongs to this user, is unused, is not expired, and whose cart hash still matches. Above ₹2000 it also needs `confirm_high_total: true`. Marking the confirmation used, inserting the order and clearing the cart happen in one transaction, and the "mark used" update only succeeds if `used_at` is still null, so two parallel calls can't place two orders.

Totals, ETAs and the address are always computed in code. The model never supplies them.

ETA is `slowest prep time in the cart + ceil(distance / 20 km/h)`, with distance as the straight line between the restaurant and the user (`src/lib/geo.ts`).

## Where each guardrail lives

| Guardrail | File | Function |
|---|---|---|
| Diet and allergen rule (one definition) | `src/guards/dish-safety.ts` | `dishBlockReason`, `dietBlockReason`, `allergenBlockReason` |
| Unsafe dishes hidden from search, with a count | `src/commerce/catalogue.ts` | `searchRestaurants` |
| Unsafe dishes hidden from menus | `src/commerce/catalogue.ts` | `getMenu` |
| `exclude_allergens` can only add to the profile list | `src/commerce/catalogue.ts` | `searchRestaurants` |
| Unsafe dish can't be added | `src/commerce/cart.ts` | `addToCart` (`ALLERGEN_BLOCKED`, `DIET_BLOCKED`) |
| Closed restaurant can't be ordered from | `src/commerce/cart.ts`, `src/commerce/orders.ts` | `addToCart`, `previewOrder`, `placeOrder` |
| One restaurant per cart | `src/commerce/cart.ts` | `addToCart` (`CART_HAS_OTHER_RESTAURANT`) |
| Cart rechecked if the profile changed | `src/commerce/orders.ts` | `assertCartSafe`, called by `previewOrder` and `placeOrder` |
| No order without a preview the user saw | `src/commerce/orders.ts` | `placeOrder` (`CONFIRMATION_INVALID`, `_USED`, `_EXPIRED`) |
| Cart can't change between preview and place | `src/commerce/cart.ts`, `src/commerce/orders.ts` | `cartHash`, `placeOrder` (`CART_CHANGED`) |
| Second yes above ₹2000 | `src/commerce/orders.ts` | `placeOrder` (`HIGH_TOTAL_NEEDS_SECOND_YES`) |
| No double order from parallel calls | `src/commerce/orders.ts` | transaction in `placeOrder` |
| Address only from the profile | `src/commerce/orders.ts`, `src/commerce/deliver-to.ts` | `previewOrder`, `placeOrder`, `deliverToUser` |
| Cancel only before cooking starts | `src/sim/lifecycle.ts`, `src/commerce/orders.ts` | `canCancel`, `cancelOrder` |
| Restaurant text treated as data | `src/guards/untrusted.ts` | `cleanDescription`, used by `getMenu` |
| Each user sees only their own cart and orders | `src/mcp/tools.ts`, `src/commerce/orders.ts` | `createTwiggyServer(user)`, `findOrder` filters by user |
| MCP needs a bearer token, cookies not accepted | `src/app/mcp/route.ts` | `handle` |
| Tokens stored hashed | `src/auth/tokens.ts` | `createToken`, `userIdForToken` |
| Genie: place_order only in a later turn than the preview, after a clear yes | `src/genie/policy.ts` | `toolsToOffer`, `checkCall`, `isYes` |
| Genie: one place_order per message, so the ₹2000 second yes is a new message | `src/genie/policy.ts`, `src/genie/history.ts` | `checkCall`, `factsFromHistory` |
| Genie: never asks for a yes without a real preview behind it | `src/genie/policy.ts`, `src/genie/agent.ts` | `asksToPlaceOrder`, `runGenieTurn` |
| Genie: asks first when the message names no food | `src/genie/policy.ts`, `src/genie/agent.ts` | `namesNoFood`, `runGenieTurn` |
| Genie: places the preview the user saw, whatever id the model sends | `src/genie/policy.ts` | `checkCall` |
| Genie: cancel only when asked, cart replace only when agreed | `src/genie/policy.ts` | `checkCall`, `asksToCancel`, `allowsCartReplace` |
| Genie: no restaurant text in the system prompt | `src/genie/prompt.ts` | `systemPrompt` |

A rule break comes back as a `CommerceError` with a code and a message written for the agent ("Tell the user why and suggest a safe alternative"). Over MCP that is a tool result with `isError: true` (the `run` helper in `src/mcp/tools.ts`). Over REST it is a 409 with `{ error, code }` (`src/app/api/commerce-response.ts`).

## Genie agent

One user message is one turn (`runGenieTurn` in `src/genie/agent.ts`):

1. Load the user's stored chat (`chat_messages`) and work out the facts the rules need: the newest preview from an earlier turn, and whether the ₹2000 second yes was already asked (`factsFromHistory`). Also load the 3 dishes the user orders most (`usualDishes`), which go into the system prompt so "my usual" works.
2. Connect an MCP client to `createTwiggyServer(user)` in memory and list its tools.
3. Loop, at most 8 model calls: send the system prompt, the history and the tools that are allowed right now to Groq. Stream text to the page. For each tool call, check it against the rules, run it through MCP, add the result, and call the model again. Stop when the model answers without a tool call, unless that answer asks for a yes with no preview behind it, which goes back to the model once.
4. Save the turn and log one line with the tool count, time and tokens.

The page gets one JSON object per line from `/api/genie`: text pieces, a row per tool call (name, arguments, ok or error or blocked, a short summary), then done.

### Models and rate limits

`src/genie/llm.ts` talks to any OpenAI-compatible chat API (Groq by default). `GENIE_MODELS` is a list tried in order: gpt-oss-120b, then qwen3.8-27b, then gpt-oss-20b. On Groq's free plan each model has its own limits (100 requests a day and 8,000 tokens a minute each, read from the response headers), so the list triples what the app can do without paying.

- A model that is limited for 10 seconds or less is waited for, since a weaker model answering now did worse than waiting (see below).
- A model that is out for longer, or down, is skipped until Groq says it is back.
- When every model is busy Genie keeps going round until one is free, but stops in time for the chat route to answer inside Vercel's 60 seconds, and shows a clear error. Nothing is ordered on an error.

To use fewer tokens, search results sent to the model drop fields it doesn't need and default to 5 restaurants (`compact.ts`), and search and menu results from earlier turns shrink to one line per dish with its id and price (`digest` in `history.ts`).

### Live order tracking

`/api/orders/live` is a server-sent events stream of the user's moving orders. Since the status follows the clock (`orderStatus`), `nextChangeAt` says exactly when it will change next, and the stream sleeps until then (at most 5 seconds, to notice a cancel) and sends only what changed. It closes after 50 seconds, inside Vercel's limit, and the browser's EventSource reconnects by itself. The chat page opens it while an order is on its way and adds a line to the chat for each change.

### Ask or act

This is the rule Genie follows. The prompt states it and the tools and `policy.ts` back it up.

- Read tools (search, menu, view cart, track) never need permission. If the message names a dish, a cuisine, a restaurant or a craving, Genie searches straight away.
- Genie asks exactly one short question only when it can't pick sensibly: nothing about food at all, a restaurant or dish that doesn't exist, or two very different options that fit equally. After one answer it picks a sensible option. It never asks twice in a row.
- Nothing about food at all is also checked in code: if every word of the message is a filler word ("something nice", "I'm hungry", "kuch accha khana") and it isn't an answer to Genie's own question, the first model step gets no tools, so it can only ask (`namesNoFood` in `policy.ts`). The prompt alone wasn't enough, models kept picking a random dish in the eval.
- add_to_cart: act when the user named or picked a dish. Swapping or changing quantities counts as picking.
- preview_order: always before an order, and again after any change to the cart. Genie shows items, total, delivery time and address, asks, and stops.
- place_order: only in a later message than the preview, only after Genie's reply showing that preview reached the user, only when that message is a clear yes (short, starts with yes or ok or haan, nothing like "but" or "wait" or "change" in it), and only once per message. Enforced in code: the tool isn't even offered otherwise.
- Above ₹2000: after the first yes Genie asks again naming the amount (either because `place_order` refused with `HIGH_TOTAL_NEEDS_SECOND_YES`, or because the model read `needs_extra_confirmation` in the preview and asked by itself), and only the next yes goes through with `confirm_high_total`. Genie sets that flag itself from the history; the model can't.
- Asking for a yes: only with a real preview. If the model asks "shall I place it?" with no `preview_order` behind it, the reply is dropped and the model is sent back once to use the tools.
- cancel_order: only when the latest message asks to cancel. replace_cart: only when the user agreed to clear the cart.
- Totals, ETAs, delivery times and the address are never worked out by the model, it quotes the tools.

### Things that went wrong with the model, and the fix in code

- It converted a UTC delivery time to IST by itself and got it wrong ("11:44 PM" for 5:13 pm). Orders now carry `expected_delivery_time_ist`.
- It sometimes writes broken tool call JSON, or calls `place_order` when it wasn't offered. Groq rejects the whole reply; Genie retries up to twice with a note saying what went wrong, each time on a model that hasn't failed on that request.
- It sometimes spends a reply on reasoning and says nothing. Genie asks once more, then falls back to "could you say that again".
- It invented a `max_spice_level` argument. That was a fair ask for "less spicy", so search has it now.
- In a live test the model failed (rate limit) right after `preview_order`, so the user never saw the preview, and the next "haan" still placed the order. A preview now only counts once Genie's reply after it reached the user (`factsFromHistory`).
- When old previews were trimmed from the history to save tokens, it previewed again on every "yes" and could never place. Previews are kept now, and on a yes turn Genie tells it which preview the yes was for.

Found by the eval script (`evals/run.ts`):

- The user said "you choose" to a list from the previous turn. That search result had been trimmed, so the model guessed `D0001`, the wrong dish at the wrong price, then had to undo it. Old results now keep dish ids and prices.
- gpt-oss-120b wrote unparseable tool arguments twice in a row on the same request, and in the next run qwen and gpt-oss-20b did the same one after the other. Retries now go to a model that hasn't failed yet, up to two of them.
- Most turns that ended without an order were searches that found nothing: the model asked for `cuisine: "Indian"` when only North Indian and South Indian exist, or put words like "light" and "jain food" in the query. Search now matches cuisines by word, reads diet words as the veg filter, ignores words no dish name has, and an empty result lists the cuisines in the city (`searchRestaurants`).
- gpt-oss-120b was limited for one second, qwen took over and answered "I picked 5 Pav Bhaji, Rs 570, should I place it?" without calling a single tool. Two fixes: short waits are waited out on the better model, and a request for a yes with no preview behind it is sent back.
- For 10 biryanis (Rs 2280) the model asked for the second yes on its own instead of calling `place_order`. The code only counted the tool's refusal, so the user would have had to say yes three times. Now either way counts.
- "something nice" was acted on in two runs out of three, even with the prompt giving it as an example of when to ask. The first step now gets no tools for a message like that.
- For 10 paneer biryanis in Pune, where there is none, the model picked a different dish and quietly made it one instead of ten. The prompt now says to keep the quantity when swapping.

## Trade-offs

Stateless MCP. Each request to `/mcp` builds a fresh server for the token's user and is handled on its own (no session id). On Vercel two requests can hit different instances, so in-memory sessions would break. The cost is a little setup work per request, which is small next to the database call.

Status computed from time. Orders have no status column. `orderStatus` in `src/sim/lifecycle.ts` works it out from `placed_at`, prep and travel minutes. There is no background worker on Vercel to move orders along, and this way the status always matches the ETA we gave. `SIM_SPEED` speeds it up for demos. The downside is that a real kitchen delay can't be shown, which is fine for a simulation.

City mismatch is a warning, not a block. Search only shows the user's city, so this only happens when a dish id is given directly. The organiser's contract test adds D0001, which is in Bengaluru, for a test user whose city we can't know, so a hard block could fail it. The cart shows a warning instead and the ETA reflects the real distance.

The description filter is a first layer only. `cleanDescription` drops sentences that look like instructions to the AI using a short list of regexes. It catches the 8 injected descriptions in the dataset without touching the other 112, but a new wording could slip past. That's acceptable because the things an injection would want (a different address, an order without a yes) are blocked in code anyway: the address comes from the profile and `place_order` needs a confirmation id the user was shown.

Genie calls the tools in memory, not over HTTP. It is still a real MCP client talking to `createTwiggyServer(user)`, so it sees the same tools, schemas and refusals as outside clients. Going through `/mcp` over the network would only add a hop and need a bearer token on the server.

Groq's API directly, no agent framework. The loop, streaming, model fallback, retries, rules and prompt are about 780 lines in `src/genie/`, all readable, and the ordering rules sit next to the loop. A framework would have hidden where tools get offered, which is exactly where the rules need to go.

Several free models instead of one paid one. The fallback means a turn can be answered by a weaker model when gpt-oss-120b is out for the day, and the eval shows that costs some quality. The safety rules don't depend on which model answers, since they are in code. On a paid Groq plan `GENIE_MODELS=openai/gpt-oss-120b` would use just the one.

Live tracking with server-sent events, not WebSockets. Updates only go one way, from server to page, and Vercel functions can stream a response but can't hold a WebSocket. The stream closes every 50 seconds and reconnects, which costs one request a minute per open page while an order is moving.

Chat history on the server. The rules check stored history ("was there a preview before this message?"), not what the browser sends. Search and menu results from earlier turns are shortened before they go back to the model to save tokens; previews and carts are kept whole.

Usual dishes come from orders, not from a separate preferences table. It is just a query over the last 20 orders that weren't cancelled, so there is nothing to keep in sync. It only knows dishes, not tastes like "likes it spicy".
