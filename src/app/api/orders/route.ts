import { z } from "zod";
import { currentUser, unauthorized } from "@/auth/request";
import { listOrders, placeOrder } from "@/commerce/orders";
import { commerceResponse } from "../commerce-response";

export async function GET(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  return Response.json({ orders: await listOrders(user) });
}

const Body = z.object({
  confirmation_id: z.string().min(1),
  confirm_high_total: z.boolean().optional(),
});

export async function POST(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  return commerceResponse(() => placeOrder(user, parsed.data));
}
