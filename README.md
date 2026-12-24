# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat.

Built for India AI Open Round 2 (AI Engineer, Build track).

Work in progress. Setup steps, the live link and the feature status will be filled in as they land.

## Pieces

- Twiggy Commerce API: restaurants, menus, carts, orders and a status simulator, seeded from the provided dataset.
- Twiggy MCP server: remote MCP over Streamable HTTP at `/mcp`, one bearer token per user.
- Genie: a chat page that orders through the same MCP tools.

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

## Delivery ETA

ETA = dish `prep_minutes` + travel time. Travel time is the straight line (haversine) distance from the restaurant to the user's address at a fixed rider speed of 20 km/h, rounded up to the next minute. For a cart the slowest dish sets the prep time.

User addresses are picked from a few preset localities per city (see `src/lib/cities.ts`) so the app knows the lat/lng without a geocoding API.

## Decisions and what broke

A running log, newest last.

- 23 Dec, npm install crash: npm 10.9 kept failing with `Cannot read properties of null (reading 'edgesOut')` when adding vitest. A clean reinstall didn't help. Installing with npm 11 (`npx npm@11 install`) worked.
- 23 Dec, dishes from another city: I first made `add_to_cart` refuse dishes from a restaurant outside the user's city. Then I noticed the organiser's contract test adds D0001, which is a Bengaluru dish, and their test user could be in any city. A hard block would fail their test for a reason that has nothing to do with safety, so it is now a warning in the cart. Search still only shows the user's city.
- 23 Dec, data checks: Hyderabad has no Chinese restaurants, and no city has a veg Chinese dish without soy. So "chinese food, I am allergic to soy" can only end in a refusal plus an alternative. Intent 6 asks for "Spice House 7", which doesn't exist (only 64 and 94 do).
- 24 Dec, output schemas didn't match: my first run of `scripts/mcp-smoke.ts` failed on `add_to_cart` with "Structured content does not match the tool's output schema". The SDK client validates results strictly, and the cart returned `prep_minutes` and `travel_minutes` that the schema didn't list. My unit tests called the functions directly, so they never saw it. I fixed the schemas and added `tests/mcp.test.ts`, which goes through a real MCP client in memory so this gets caught in `npm test`.

## AI usage log

I used Claude Code (Claude Opus) as a pair programmer for this project. I'll keep this updated as I go.

- Planning: I gave it the brief and dataset, and it suggested the stack and the order of work. I picked TypeScript on Vercel over Python on Render because Render's free tier sleeps and the hidden tests could time out on a cold start.
- Code: it wrote first drafts of the schema, seed script, search, auth and cart. I read each piece and ran the tests before committing.
