import { currentUser, unauthorized } from "@/auth/request";
import { trackOrder } from "@/commerce/orders";
import { commerceResponse, orderIdFrom } from "../../commerce-response";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await currentUser(req);
  if (!user) return unauthorized();

  const id = orderIdFrom((await ctx.params).id);
  if (!id) return Response.json({ error: "order id should be a number" }, { status: 400 });
  return commerceResponse(() => trackOrder(user, id));
}
