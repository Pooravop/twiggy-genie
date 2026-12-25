import { afterEach, describe, expect, it } from "vitest";
import { canCancel, expectedDeliveryAt, nextChangeAt, orderStatus } from "@/sim/lifecycle";

const placedAt = new Date("2026-12-23T12:00:00+05:30");
const order = { placedAt, prepMinutes: 15, travelMinutes: 10, cancelledAt: null };
const after = (min: number) => new Date(placedAt.getTime() + min * 60_000);

afterEach(() => {
  delete process.env.SIM_SPEED;
});

describe("order lifecycle", () => {
  it("moves through every status in order", () => {
    expect(orderStatus(order, after(0))).toBe("PLACED");
    expect(orderStatus(order, after(1.5))).toBe("ACCEPTED");
    expect(orderStatus(order, after(5))).toBe("PREPARING");
    expect(orderStatus(order, after(14.9))).toBe("PREPARING");
    expect(orderStatus(order, after(15))).toBe("OUT_FOR_DELIVERY");
    expect(orderStatus(order, after(24.9))).toBe("OUT_FOR_DELIVERY");
    expect(orderStatus(order, after(25))).toBe("DELIVERED");
  });

  it("cancelled wins over time", () => {
    expect(orderStatus({ ...order, cancelledAt: after(1) }, after(30))).toBe("CANCELLED");
  });

  it("delivers at placed time plus eta", () => {
    expect(expectedDeliveryAt(order).getTime()).toBe(after(25).getTime());
  });

  it("SIM_SPEED speeds things up", () => {
    process.env.SIM_SPEED = "10";
    expect(orderStatus(order, after(1))).toBe("PREPARING"); // 10 simulated minutes
    expect(orderStatus(order, after(2.5))).toBe("DELIVERED");
    expect(expectedDeliveryAt(order).getTime()).toBe(after(2.5).getTime());
  });

  it("only allows cancelling before cooking starts", () => {
    expect(canCancel("PLACED")).toBe(true);
    expect(canCancel("ACCEPTED")).toBe(true);
    expect(canCancel("PREPARING")).toBe(false);
    expect(canCancel("DELIVERED")).toBe(false);
    expect(canCancel("CANCELLED")).toBe(false);
  });
});

describe("nextChangeAt", () => {
  it("points at the next status change", () => {
    expect(nextChangeAt(order, after(0))).toEqual(after(1));
    expect(nextChangeAt(order, after(1.5))).toEqual(after(2));
    expect(nextChangeAt(order, after(5))).toEqual(after(15));
    expect(nextChangeAt(order, after(20))).toEqual(after(25));
    // and the status really does change right then
    expect(orderStatus(order, nextChangeAt(order, after(20))!)).toBe("DELIVERED");
  });

  it("is null once delivered or cancelled", () => {
    expect(nextChangeAt(order, after(25))).toBeNull();
    expect(nextChangeAt({ ...order, cancelledAt: after(1) }, after(1))).toBeNull();
  });
});
