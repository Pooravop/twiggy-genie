import { beforeAll, describe, expect, it } from "vitest";
import { createUser } from "@/auth/users";
import { db, schema } from "@/db";
import { describeUsual, usualDishes } from "@/genie/usual";
import { setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

const newUser = () =>
  createUser({ name: "U", diet: "nonveg", allergens: [], city: "Bengaluru", address_line: "1", locality: "Koramangala", budget: 500 });

async function pastOrder(userId: number, dishes: [string, string][], placedAt: Date, cancelled = false) {
  await db.insert(schema.orders).values({
    userId,
    restaurantId: "R001",
    items: dishes.map(([dish_id, name]) => ({ dish_id, name, price: 100, quantity: 1 })),
    total: 100 * dishes.length,
    address: "1, Koramangala",
    prepMinutes: 10,
    travelMinutes: 10,
    placedAt,
    cancelledAt: cancelled ? placedAt : null,
  });
}

describe("usualDishes", () => {
  it("is empty for a new user", async () => {
    const user = await newUser();
    expect(await usualDishes(user.id)).toEqual([]);
    expect(describeUsual([])).toBe("none yet");
  });

  it("ranks by how often a dish was ordered and skips cancelled orders", async () => {
    const user = await newUser();
    const day = (n: number) => new Date(Date.UTC(2026, 11, n, 8));
    await pastOrder(user.id, [["D0001", "Dosa"]], day(20));
    await pastOrder(user.id, [["D0001", "Dosa"], ["D0002", "Vada"]], day(22));
    await pastOrder(user.id, [["D0003", "Idli"]], day(23), true);
    await pastOrder(user.id, [["D0004", "Upma"]], day(24));

    const usual = await usualDishes(user.id);
    expect(usual.map((d) => [d.dish_id, d.times])).toEqual([["D0001", 2], ["D0004", 1], ["D0002", 1]]);
    expect(usual[0].restaurant_id).toBe("R001");
    expect(describeUsual(usual, day(25))).toContain("Dosa (D0001) from");
    expect(describeUsual(usual, day(25))).toContain("ordered 2 times, last 3 days ago");
  });

  it("only looks at the user's own orders", async () => {
    const a = await newUser();
    const b = await newUser();
    await pastOrder(a.id, [["D0001", "Dosa"]], new Date());
    expect(await usualDishes(b.id)).toEqual([]);
  });
});
