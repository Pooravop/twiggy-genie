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
