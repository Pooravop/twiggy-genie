"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { CITIES, CITY_NAMES } from "@/lib/cities";
import { ALLERGENS } from "@/lib/profile";

const DIET_LABELS = { veg: "Vegetarian", eggetarian: "Eggetarian", jain: "Jain", nonveg: "Non-veg" };

export default function SignupPage() {
  const [city, setCity] = useState(CITY_NAMES[0]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(e.currentTarget);
    const res = await fetch("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: form.get("name"),
        email: form.get("email"),
        password: form.get("password"),
        diet: form.get("diet"),
        allergens: form.getAll("allergens"),
        city: form.get("city"),
        locality: form.get("locality"),
        address_line: form.get("address_line") || undefined,
        budget: Number(form.get("budget")),
      }),
    });
    if (res.ok) {
      window.location.href = "/";
      return;
    }
    const body = await res.json().catch(() => ({}));
    setError(body.error ?? "Could not sign up.");
    setBusy(false);
  }

  return (
    <main className="auth">
      <h1>Create your Twiggy account</h1>
      <form onSubmit={submit}>
        <label>
          Name
          <input name="name" required maxLength={60} autoComplete="name" />
        </label>
        <label>
          Email
          <input name="email" type="email" required autoComplete="email" />
        </label>
        <label>
          Password (8 characters or more)
          <input name="password" type="password" required minLength={8} autoComplete="new-password" />
        </label>

        <label>
          Diet
          <select name="diet" defaultValue="veg">
            {Object.entries(DIET_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>Allergies</legend>
          {ALLERGENS.map((a) => (
            <label key={a} className="check">
              <input type="checkbox" name="allergens" value={a} /> {a.replace("_", " ")}
            </label>
          ))}
        </fieldset>

        <label>
          City
          <select name="city" value={city} onChange={(e) => setCity(e.target.value)}>
            {CITY_NAMES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Area
          <select name="locality" key={city}>
            {CITIES[city].map((l) => (
              <option key={l.name}>{l.name}</option>
            ))}
          </select>
        </label>
        <label>
          House and street (optional)
          <input name="address_line" maxLength={120} autoComplete="street-address" />
        </label>
        <label>
          Usual budget per order (Rs)
          <input name="budget" type="number" min={50} max={20000} defaultValue={500} required />
        </label>

        {error && <p className="error">{error}</p>}
        <button disabled={busy}>{busy ? "Creating account" : "Sign up"}</button>
      </form>
      <p>
        Have an account? <Link href="/login">Log in</Link>
      </p>
    </main>
  );
}
