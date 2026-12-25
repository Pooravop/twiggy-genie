"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { publicProfile } from "@/auth/users";
import type { GenieEvent } from "@/genie/agent";
import type { DisplayItem } from "@/genie/history";

type Profile = ReturnType<typeof publicProfile>;
type Item = DisplayItem | { kind: "error" | "status"; text: string };

type Cart = {
  restaurant: { name: string } | null;
  warnings: string[];
  items: { dish_id: string; name: string; quantity: number; line_total: number }[];
  item_total: number;
  delivery_eta_minutes: number | null;
};
type Order = {
  order_id: number;
  status: string;
  restaurant_name?: string;
  total: number;
  expected_delivery_at: string;
  can_cancel: boolean;
};

const SUGGESTIONS = [
  "Something veg under Rs 300",
  "Paneer biryani, quick please",
  "Kuch spicy chahiye, 2 logon ke liye",
  "Where is my order?",
];

// the prompt asks for plain text, but the model still uses **bold** now and then
const plain = (text: string) => text.replace(/\*\*(.+?)\*\*/g, "$1");

const ACTIVE = new Set(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);

const STATUS_WORDS: Record<string, string> = {
  ACCEPTED: "was accepted by the restaurant",
  PREPARING: "is being prepared",
  OUT_FOR_DELIVERY: "is out for delivery",
  DELIVERED: "was delivered. Enjoy!",
  CANCELLED: "was cancelled",
};

export default function Chat({ user }: { user: Profile }) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const bottom = useRef<HTMLDivElement>(null);
  // last status seen per order, so only a real change adds a line to the chat
  const known = useRef(new Map<number, string>());

  const refreshSide = useCallback(async () => {
    const [c, o] = await Promise.all([fetch("/api/cart"), fetch("/api/orders")]);
    if (c.ok) setCart(await c.json());
    if (o.ok) setOrders((await o.json()).orders.slice(0, 3));
  }, []);

  useEffect(() => {
    fetch("/api/genie")
      .then((r) => r.json())
      .then((d) => setItems(d.items ?? []));
    refreshSide();
  }, [refreshSide]);

  useEffect(() => {
    for (const o of orders) if (!known.current.has(o.order_id)) known.current.set(o.order_id, o.status);
  }, [orders]);

  // while an order is on its way the server pushes each status change
  const hasActive = orders.some((o) => ACTIVE.has(o.status));
  useEffect(() => {
    if (!hasActive) return;
    const source = new EventSource("/api/orders/live");
    source.addEventListener("order", (ev) => {
      const order = JSON.parse((ev as MessageEvent).data) as Order;
      const before = known.current.get(order.order_id);
      known.current.set(order.order_id, order.status);
      setOrders((prev) => prev.map((o) => (o.order_id === order.order_id ? order : o)));
      if (before && before !== order.status && STATUS_WORDS[order.status]) {
        const text = `Order ${order.order_id} from ${order.restaurant_name} ${STATUS_WORDS[order.status]}`;
        setItems((prev) => [...prev, { kind: "status", text }]);
      }
    });
    source.addEventListener("idle", () => source.close());
    return () => source.close();
  }, [hasActive]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [items]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setItems((prev) => [...prev, { kind: "user", text }]);

    try {
      const res = await fetch("/api/genie", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      if (!res.ok || !res.body) throw new Error(`status ${res.status}`);

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) handleEvent(JSON.parse(line));
      }
    } catch {
      setItems((prev) => [...prev, { kind: "error", text: "Lost the connection to Genie. Nothing was ordered, please try again." }]);
    }
    setBusy(false);
    refreshSide();
  }

  function handleEvent(e: GenieEvent) {
    if (e.type === "text") {
      setItems((prev) => {
        const last = prev.at(-1);
        if (last?.kind === "assistant") return [...prev.slice(0, -1), { ...last, text: last.text + e.delta }];
        return [...prev, { kind: "assistant", text: e.delta }];
      });
    } else if (e.type === "tool") {
      const { name, args, status, summary } = e;
      setItems((prev) => [...prev, { kind: "tool", name, args, status, summary }]);
      refreshSide();
    } else if (e.type === "reset") {
      setItems((prev) => (prev.at(-1)?.kind === "assistant" ? prev.slice(0, -1) : prev));
    } else if (e.type === "error") {
      setItems((prev) => [...prev, { kind: "error", text: e.message }]);
    }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = e.currentTarget.elements.namedItem("message") as HTMLInputElement;
    send(input.value);
    input.value = "";
  }

  async function newChat() {
    await fetch("/api/genie", { method: "DELETE" });
    setItems([]);
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/";
  }

  async function cancel(orderId: number) {
    await fetch(`/api/orders/${orderId}/cancel`, { method: "POST" });
    refreshSide();
  }

  return (
    <div className="app">
      <header className="topbar">
        <strong>Twiggy Genie</strong>
        <span className="who muted">
          {user.name} · {user.diet}
          {user.allergens.length ? ` · no ${user.allergens.join(", ")}` : ""} · {user.address}
        </span>
        <button className="plain" onClick={newChat} disabled={busy}>
          New chat
        </button>
        <button className="plain" onClick={logout}>
          Log out
        </button>
      </header>

      <div className="panes">
        <section className="chat">
          <div className="messages">
            {items.length === 0 && (
              <div>
                <p className="muted">Tell Genie what you feel like eating.</p>
                <div className="suggestions">
                  {(orders.length ? ["Order my usual", ...SUGGESTIONS.slice(0, 3)] : SUGGESTIONS).map((s) => (
                    <button key={s} className="plain" onClick={() => send(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {items.map((item, i) =>
              item.kind === "tool" ? (
                <div key={i} className={`toolrow ${item.status}`}>
                  {item.name} {item.args !== "{}" ? item.args : ""} → {item.summary}
                </div>
              ) : (
                <div key={i} className={`msg ${item.kind}`}>
                  {item.kind === "assistant" ? plain(item.text) : item.text}
                </div>
              ),
            )}
            {busy && items.at(-1)?.kind !== "assistant" && <div className="muted">Genie is working</div>}
            <div ref={bottom} />
          </div>
          <form className="composer" onSubmit={submit}>
            <input name="message" placeholder="I want something light for dinner" autoComplete="off" maxLength={1000} />
            <button disabled={busy}>Send</button>
          </form>
        </section>

        <aside className="side">
          <h2>Cart</h2>
          {!cart?.restaurant ? (
            <p className="muted">Empty</p>
          ) : (
            <>
              <p className="muted">{cart.restaurant.name}</p>
              {cart.items.map((i) => (
                <div key={i.dish_id} className="line">
                  <span>
                    {i.quantity} x {i.name}
                  </span>
                  <span>Rs {i.line_total}</span>
                </div>
              ))}
              <div className="line">
                <strong>Total</strong>
                <strong>Rs {cart.item_total}</strong>
              </div>
              <p className="muted">Delivery in about {cart.delivery_eta_minutes} min</p>
              {cart.warnings.map((w) => (
                <p key={w} className="error">
                  {w}
                </p>
              ))}
            </>
          )}

          <h2>Recent orders</h2>
          {orders.length === 0 && <p className="muted">None yet</p>}
          {orders.map((o) => (
            <div key={o.order_id} className="order">
              <div className="line">
                <span>
                  #{o.order_id} {o.restaurant_name}
                </span>
                <span>Rs {o.total}</span>
              </div>
              <div className="status">{o.status.replaceAll("_", " ").toLowerCase()}</div>
              {ACTIVE.has(o.status) && (
                <div className="muted">
                  Arrives around{" "}
                  {new Date(o.expected_delivery_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}
                </div>
              )}
              {o.can_cancel && (
                <button className="plain" onClick={() => cancel(o.order_id)}>
                  Cancel
                </button>
              )}
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
