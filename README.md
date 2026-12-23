# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat.

Built for India AI Open Round 2 (AI Engineer, Build track).

Work in progress. Setup steps, the live link and the feature status will be filled in as they land.

## Pieces

- Twiggy Commerce API: restaurants, menus, carts, orders and a status simulator, seeded from the provided dataset.
- Twiggy MCP server: remote MCP over Streamable HTTP at `/mcp`, one bearer token per user.
- Genie: a chat page that orders through the same MCP tools.
