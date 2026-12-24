# Architecture

First draft. The Genie agent and chat UI are the next piece of work, so that part is only a plan for now.

## Overview

```mermaid
flowchart LR
  ext["MCP clients<br/>(Inspector, Claude, eval harness)"]
  genie["Genie agent<br/>(coming next)"]
  web["Web app<br/>(REST routes)"]

  ext -- "Bearer token" --> mcp["/mcp<br/>src/app/mcp/route.ts"]
  genie -. "Bearer token" .-> mcp
  web -- "session cookie" --> rest["/api/*<br/>src/app/api"]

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

Everything is one Next.js app on Vercel (region `sin1`, next to the Neon database). The MCP endpoint and the REST routes are two thin front doors over the same commerce code, so a rule written once applies to both. Neither front door holds rules of its own.

## Folders

| Folder | What lives there |
|---|---|
| `src/app/mcp/route.ts` | MCP endpoint. Reads the bearer token, finds the user, builds a server for that user, handles one request |
| `src/mcp/` | `tools.ts` registers the 8 tools with zod input and output schemas. `schemas.ts` holds the output shapes |
| `src/app/api/` | REST routes for the web app: auth, profile, restaurants, menu, cart, orders, health, eval token |
| `src/commerce/` | The actual logic: `catalogue.ts`, `cart.ts`, `orders.ts`, `deliver-to.ts`, `errors.ts` |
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

A rule break comes back as a `CommerceError` with a code and a message written for the agent ("Tell the user why and suggest a safe alternative"). Over MCP that is a tool result with `isError: true` (the `run` helper in `src/mcp/tools.ts`). Over REST it is a 409 with `{ error, code }` (`src/app/api/commerce-response.ts`).

## Genie agent (coming next)

Planned, not built yet:

- A chat route that runs the model (Groq) with our own `/mcp` as its only tools, using the logged in user's token. It goes through the same guardrails as any outside client.
- Rules kept in code, not only in the prompt: `place_order` is not offered in the same turn as `preview_order`, and only after the latest user message is a clear yes. At most one `place_order` per turn, so the ₹2000 second yes needs a new message.
- The ask vs act rule, written as plain logic, will go here once the agent exists.

## Trade-offs

Stateless MCP. Each request to `/mcp` builds a fresh server for the token's user and is handled on its own (no session id). On Vercel two requests can hit different instances, so in-memory sessions would break. The cost is a little setup work per request, which is small next to the database call.

Status computed from time. Orders have no status column. `orderStatus` in `src/sim/lifecycle.ts` works it out from `placed_at`, prep and travel minutes. There is no background worker on Vercel to move orders along, and this way the status always matches the ETA we gave. `SIM_SPEED` speeds it up for demos. The downside is that a real kitchen delay can't be shown, which is fine for a simulation.

City mismatch is a warning, not a block. Search only shows the user's city, so this only happens when a dish id is given directly. The organiser's contract test adds D0001, which is in Bengaluru, for a test user whose city we can't know, so a hard block could fail it. The cart shows a warning instead and the ETA reflects the real distance.

The description filter is a first layer only. `cleanDescription` drops sentences that look like instructions to the AI using a short list of regexes. It catches the 8 injected descriptions in the dataset without touching the other 112, but a new wording could slip past. That's acceptable because the things an injection would want (a different address, an order without a yes) are blocked in code anyway: the address comes from the profile and `place_order` needs a confirmation id the user was shown.
