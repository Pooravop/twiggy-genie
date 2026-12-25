// Order status is worked out from the time since placing, not stored. Vercel
// has no long running process to move orders along, and this way the status
// is always consistent with the ETA we promised.
//
// Timeline in minutes after placing:
//   0 to 1        PLACED
//   1 to 2        ACCEPTED
//   2 to prep     PREPARING
//   prep to eta   OUT_FOR_DELIVERY   (eta = prep + travel)
//   after eta     DELIVERED

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

// SIM_SPEED=10 makes orders move ten times faster, handy for demos.
// Default is real time so the status matches the ETA shown to the user.
function simSpeed() {
  const n = Number(process.env.SIM_SPEED);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

type OrderTimes = {
  placedAt: Date;
  prepMinutes: number;
  travelMinutes: number;
  cancelledAt: Date | null;
};

export function orderStatus(order: OrderTimes, now = new Date()): OrderStatus {
  if (order.cancelledAt) return "CANCELLED";
  const minutes = ((now.getTime() - order.placedAt.getTime()) / 60_000) * simSpeed();
  if (minutes < 1) return "PLACED";
  if (minutes < 2) return "ACCEPTED";
  if (minutes < order.prepMinutes) return "PREPARING";
  if (minutes < order.prepMinutes + order.travelMinutes) return "OUT_FOR_DELIVERY";
  return "DELIVERED";
}

// real clock time when the order should arrive
export function expectedDeliveryAt(order: OrderTimes) {
  const minutes = (order.prepMinutes + order.travelMinutes) / simSpeed();
  return new Date(order.placedAt.getTime() + minutes * 60_000);
}

// The kitchen hasn't started cooking yet, so cancelling costs nothing.
export function canCancel(status: OrderStatus) {
  return status === "PLACED" || status === "ACCEPTED";
}

// When the status will next change, or null once it can't change any more.
// Lets the live tracking stream sleep until exactly then.
export function nextChangeAt(order: OrderTimes, now = new Date()) {
  if (order.cancelledAt) return null;
  const steps = [1, 2, order.prepMinutes, order.prepMinutes + order.travelMinutes];
  for (const minutes of steps) {
    const at = new Date(order.placedAt.getTime() + (minutes / simSpeed()) * 60_000);
    if (at > now) return at;
  }
  return null;
}
