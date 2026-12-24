import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { tokenFromRequest } from "@/auth/request";
import { userIdForToken } from "@/auth/tokens";
import { getUser } from "@/auth/users";
import { createTwiggyServer } from "@/mcp/tools";

export const maxDuration = 60;

function needToken() {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code: -32001, message: "Missing or invalid bearer token. Get one from POST /api/eval/token." },
      id: null,
    },
    { status: 401, headers: { "www-authenticate": 'Bearer realm="twiggy"' } },
  );
}

// Stateless Streamable HTTP: every request is checked and handled on its own,
// so it works on serverless where requests can land on different instances.
async function handle(req: Request) {
  // only the Authorization header here, the web session cookie is not accepted on /mcp
  const token = req.headers.get("authorization") ? tokenFromRequest(req) : null;
  const userId = token ? await userIdForToken(token) : null;
  const user = userId ? await getUser(userId) : null;
  if (!user) return needToken();

  const server = createTwiggyServer(user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
