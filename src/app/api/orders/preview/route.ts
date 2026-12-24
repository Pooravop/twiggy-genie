import { currentUser, unauthorized } from "@/auth/request";
import { previewOrder } from "@/commerce/orders";
import { commerceResponse } from "../../commerce-response";

export async function POST(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  return commerceResponse(() => previewOrder(user));
}
