import { z } from "zod";
import { currentUser, unauthorized } from "@/auth/request";
import { runGenieTurn } from "@/genie/agent";
import { clearHistory, loadHistory, toDisplay } from "@/genie/history";

export const maxDuration = 60;

export async function GET(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  return Response.json({ items: toDisplay(await loadHistory(user.id)) });
}

const Body = z.object({ message: z.string().trim().min(1).max(1000) });

// Streams one JSON object per line: text deltas, tool rows, then done or error.
export async function POST(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "send { message }" }, { status: 400 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: unknown) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      try {
        await runGenieTurn(user, parsed.data.message, send);
      } catch (err) {
        console.error("genie turn failed", err);
        send({ type: "error", message: "Something went wrong on our side. Nothing was ordered, please try again." });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function DELETE(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  await clearHistory(user.id);
  return Response.json({ ok: true });
}
