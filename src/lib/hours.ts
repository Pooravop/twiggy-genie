// open_hours looks like "10:00-23:00" or "18:00-02:00". The second kind
// crosses midnight, so 01:00 is inside it and 17:00 is not.

function toMinutes(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

// Restaurants are all in India, so check against IST whatever the server timezone is.
export function istMinutesOfDay(now: Date) {
  const istMs = now.getTime() + (5 * 60 + 30) * 60_000;
  const d = new Date(istMs);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function withinOpenHours(openHours: string, now: Date) {
  const [start, end] = openHours.split("-").map(toMinutes);
  const t = istMinutesOfDay(now);
  if (start <= end) return t >= start && t < end;
  return t >= start || t < end;
}

// "5:13 pm" in IST, so nobody (the model included) has to convert from UTC
export function istClock(date: Date) {
  const t = istMinutesOfDay(date);
  const h = Math.floor(t / 60);
  const m = String(t % 60).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}`;
}
