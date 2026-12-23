import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/auth/password";
import { tokenFromRequest } from "@/auth/request";
import { createToken, deleteToken, userIdForToken } from "@/auth/tokens";
import { createUser } from "@/auth/users";
import { normalizeAllergens, normalizeCity, normalizeDiet } from "@/lib/profile";
import { setupDb } from "./helpers";

beforeAll(setupDb, 60_000);

describe("passwords", () => {
  it("verifies the right password and rejects a wrong one", async () => {
    const stored = await hashPassword("masala dosa");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("masala dosa", stored)).toBe(true);
    expect(await verifyPassword("masala dose", stored)).toBe(false);
  });
});

describe("tokens", () => {
  it("maps a token to its user and stops working after delete", async () => {
    const user = await createUser({ name: "A", diet: "veg", allergens: [], city: "Pune", budget: 500 });
    const token = await createToken(user.id);
    expect(await userIdForToken(token)).toBe(user.id);
    expect(await userIdForToken(token + "x")).toBeNull();
    await deleteToken(token);
    expect(await userIdForToken(token)).toBeNull();
  });

  it("rejects an expired token", async () => {
    const user = await createUser({ name: "B", diet: "veg", allergens: [], city: "Pune", budget: 500 });
    const token = await createToken(user.id, -1);
    expect(await userIdForToken(token)).toBeNull();
  });

  it("reads bearer header first, then cookie", () => {
    const bearer = new Request("http://x", { headers: { authorization: "Bearer tg_abc" } });
    expect(tokenFromRequest(bearer)).toBe("tg_abc");
    const cookie = new Request("http://x", { headers: { cookie: "a=1; twiggy_session=tg_def" } });
    expect(tokenFromRequest(cookie)).toBe("tg_def");
    expect(tokenFromRequest(new Request("http://x"))).toBeNull();
  });
});

describe("profile normalising", () => {
  it("maps diet and city spellings", () => {
    expect(normalizeDiet("Non-Veg")).toBe("nonveg");
    expect(normalizeDiet("vegetarian")).toBe("veg");
    expect(normalizeDiet("keto")).toBeNull();
    expect(normalizeCity("bangalore")).toBe("Bengaluru");
    expect(normalizeCity("PUNE")).toBe("Pune");
    expect(normalizeCity("Goa")).toBeNull();
  });

  it("maps allergen spellings and keeps unknown ones", () => {
    expect(normalizeAllergens(["Peanuts", "milk", "tree nut"])).toEqual(["peanut", "dairy", "tree_nut"]);
    expect(normalizeAllergens(["nuts"])).toEqual(["peanut", "tree_nut"]);
    expect(normalizeAllergens(["sesame"])).toEqual(["sesame"]);
  });

  it("builds the address from the locality", async () => {
    const user = await createUser({
      name: "C",
      diet: "jain",
      allergens: ["Gluten"],
      city: "Bengaluru",
      locality: "Indiranagar",
      address_line: "12, 4th Cross",
      budget: 600,
    });
    expect(user.address).toBe("12, 4th Cross, Indiranagar, Bengaluru");
    expect(user.allergens).toEqual(["gluten"]);
    expect(user.lat).toBeCloseTo(12.9719);
  });
});
