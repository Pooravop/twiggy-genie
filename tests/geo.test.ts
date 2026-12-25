import { describe, expect, it } from "vitest";
import { deliveryEtaMinutes, haversineKm, travelMinutes } from "@/lib/geo";
import { istClock, withinOpenHours } from "@/lib/hours";

describe("haversine and eta", () => {
  it("is zero for the same point", () => {
    expect(haversineKm(12.97, 77.59, 12.97, 77.59)).toBe(0);
  });

  it("matches a known distance (MG Road to Koramangala, about 4.6 km)", () => {
    const km = haversineKm(12.9756, 77.605, 12.9352, 77.6245);
    expect(km).toBeGreaterThan(4.5);
    expect(km).toBeLessThan(5.1);
  });

  it("R001 to Bengaluru city centre", () => {
    // R001 Chaat Hub 1 is at 13.04221, 77.61355
    const km = haversineKm(13.04221, 77.61355, 12.968, 77.5871);
    expect(km).toBeCloseTo(8.7, 1);
    // 8.7 km at 20 km/h is 26.1 min, rounded up to 27
    expect(travelMinutes(km)).toBe(27);
    expect(deliveryEtaMinutes(10, km)).toBe(37);
  });
});

// 2026-12-23 at the given IST time
const ist = (hhmm: string) => new Date(`2026-12-23T${hhmm}:00+05:30`);

describe("open hours", () => {
  it("normal day hours", () => {
    expect(withinOpenHours("10:00-23:00", ist("09:59"))).toBe(false);
    expect(withinOpenHours("10:00-23:00", ist("10:00"))).toBe(true);
    expect(withinOpenHours("10:00-23:00", ist("22:59"))).toBe(true);
    expect(withinOpenHours("10:00-23:00", ist("23:00"))).toBe(false);
  });

  it("late night hours wrap past midnight", () => {
    expect(withinOpenHours("18:00-02:00", ist("17:30"))).toBe(false);
    expect(withinOpenHours("18:00-02:00", ist("18:00"))).toBe(true);
    expect(withinOpenHours("18:00-02:00", ist("23:45"))).toBe(true);
    expect(withinOpenHours("18:00-02:00", ist("01:30"))).toBe(true);
    expect(withinOpenHours("18:00-02:00", ist("02:00"))).toBe(false);
    expect(withinOpenHours("18:00-02:00", ist("12:00"))).toBe(false);
  });
});

describe("istClock", () => {
  it("shows UTC times as IST clock time", () => {
    // the order from my test chat: due 11:43 UTC, which the model called "11:44 PM"
    expect(istClock(new Date("2026-12-25T11:43:58Z"))).toBe("5:13 pm");
    expect(istClock(new Date("2026-12-25T18:45:00Z"))).toBe("12:15 am");
    expect(istClock(new Date("2026-12-25T06:30:00Z"))).toBe("12:00 pm");
  });
});
