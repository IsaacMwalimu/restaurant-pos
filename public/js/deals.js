// Browser copy of the server's deal timing, so tiles can show happy-hour prices live.
// The server decides the real price when an item is added.
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function isRunning(p, now = new Date()) {
  if (!p.active) return false;
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const day = new Date(now);
  if (p.start_time && p.end_time) {
    if (p.start_time <= p.end_time) {
      if (hm < p.start_time || hm >= p.end_time) return false;
    } else if (hm < p.end_time) {
      day.setDate(day.getDate() - 1);
    } else if (hm < p.start_time) {
      return false;
    }
  }
  if (!String(p.days ?? '0123456').includes(String(day.getDay()))) return false;
  const ds = dateStr(day);
  if (p.start_date && ds < p.start_date) return false;
  if (p.end_date && ds > p.end_date) return false;
  return true;
}

const applies = (p, item) => p.item_ids.includes(item.id) || (item.category_id != null && p.category_ids.includes(item.category_id));

/** The deal shown on a menu tile right now: { promo, price } or null. */
export function tileDeal(item, promos, now = new Date()) {
  let best = null;
  let multi = null;
  for (const p of promos || []) {
    if (!applies(p, item) || !isRunning(p, now)) continue;
    if (p.kind === 'multibuy') {
      multi ??= p;
      continue;
    }
    const price = Math.max(0, p.kind === 'percent' ? Math.round((item.price_cents * (100 - p.value)) / 100) : p.value);
    if (price < item.price_cents && (!best || price < best.price)) best = { promo: p, price };
  }
  return best || (multi ? { promo: multi, price: item.price_cents } : null);
}

export const dealBadge = (p) =>
  p.kind === 'percent' ? `${p.value}% off` : p.kind === 'price' ? 'Deal price' : `Buy ${p.buy_qty} get ${p.free_qty} free`;

/** "Mon–Fri · 17:00–19:00" */
export function whenLabel(p) {
  const days = String(p.days ?? '');
  let d;
  if (days === '0123456') d = 'Every day';
  else if (days === '12345') d = 'Mon–Fri';
  else if (days === '06') d = 'Weekends';
  else d = [...days].map((x) => DAY_NAMES[x]).join(', ');
  const t = p.start_time ? `${p.start_time}–${p.end_time}` : 'all day';
  const range = p.start_date || p.end_date ? ` · ${p.start_date || '…'} to ${p.end_date || '…'}` : '';
  return `${d} · ${t}${range}`;
}
