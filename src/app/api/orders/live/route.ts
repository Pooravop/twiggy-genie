import { currentUser, unauthorized } from "@/auth/request";
import { recentOrderTimes } from "@/commerce/orders";

export const maxDuration = 60;

// Server-sent events with the status of the user's moving orders. Status
// follows the clock, so the stream sleeps until the next change is due (or
// 5 s, to notice a cancel) and sends only what changed. It closes before the
// function time limit and EventSource reconnects on its own.
const STREAM_FOR_MS = 50_000;
const MAX_SLEEP_MS = 5_000;

export async function GET(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) =>
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      controller.enqueue(encoder.encode("retry: 1000\n\n"));

      const sent = new Map<number, string>();
      const until = Date.now() + STREAM_FOR_MS;
      while (!req.signal.aborted && Date.now() < until) {
        const recent = await recentOrderTimes(user);
        for (const { view, nextChangeAt } of recent) {
          // orders that were already finished when the stream opened are old news
          if (!nextChangeAt && !sent.has(view.order_id)) continue;
          if (sent.get(view.order_id) === view.status) continue;
          sent.set(view.order_id, view.status);
          send("order", view);
        }
        const live = recent.filter((o) => o.nextChangeAt);
        if (!live.length) {
          send("idle", {});
          break;
        }
        const soonest = Math.min(...live.map((o) => o.nextChangeAt!.getTime()));
        const sleep = Math.min(Math.max(soonest - Date.now(), 0) + 50, MAX_SLEEP_MS, until - Date.now());
        await new Promise((r) => setTimeout(r, Math.max(sleep, 0)));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" },
  });
}
