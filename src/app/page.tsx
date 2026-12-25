import { cookies } from "next/headers";
import Link from "next/link";
import { SESSION_COOKIE } from "@/auth/request";
import { userIdForToken } from "@/auth/tokens";
import { getUser, publicProfile } from "@/auth/users";
import Chat from "./chat";

async function loggedInUser() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const userId = token ? await userIdForToken(token) : null;
  return userId ? getUser(userId) : null;
}

export default async function Home() {
  const user = await loggedInUser();
  if (user) return <Chat user={publicProfile(user)} />;

  return (
    <main className="landing">
      <h1>Twiggy Genie</h1>
      <p>Order food by chatting. Tell Genie what you feel like eating, it finds dishes that fit your diet and allergies, shows you the total and waits for your yes before ordering.</p>
      <p>
        <Link href="/signup">Create an account</Link> or <Link href="/login">log in</Link>.
      </p>
      <h2>Use it from your own AI assistant</h2>
      <p>
        Twiggy is also a remote MCP server at <code>/mcp</code> with 8 tools (search, menu, cart, preview, place, track,
        cancel). Get a bearer token from <code>POST /api/eval/token</code>. The README has the details.
      </p>
    </main>
  );
}
