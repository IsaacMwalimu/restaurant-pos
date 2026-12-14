// Deals: happy-hour prices (percent off / fixed price) and multi-buys ("buy 2, get 1 free"),
// limited to days of the week, a time window and optional start/end dates.
import { q } from './db.js';

export function loadPromotions({ activeOnly = false } = {}) {
  const promos = q.all(`SELECT * FROM promotions ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY active DESC, name`);
  const targets = q.all('SELECT * FROM promotion_targets');
  for (const p of promos) {
    p.item_ids = targets.filter((t) => t.promotion_id === p.id && t.kind === 'item').map((t) => t.target_id);
    p.category_ids = targets.filter((t) => t.promotion_id === p.id && t.kind === 'category').map((t) => t.target_id);
  }
  return promos;
}

const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * Is the deal running at `now`? A window that ends before it starts runs past
 * midnight (e.g. 21:00–02:00); the hours after midnight belong to the previous day.
 */
export function isRunning(p, now = new Date()) {
  if (!p.active) return false;
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  let day = new Date(now);
  if (p.start_time && p.end_time) {
    if (p.start_time <= p.end_time) {
      if (hm < p.start_time || hm >= p.end_time) return false;
    } else if (hm < p.end_time) {
      day.setDate(day.getDate() - 1); // still the previous evening's session
    } else if (hm < p.start_time) {
      return false;
    }
  } else if (p.start_time && hm < p.start_time) {
    return false;
  } else if (p.end_time && hm >= p.end_time) {
    return false;
  }
  if (!String(p.days ?? '0123456').includes(String(day.getDay()))) return false;
  const ds = dateStr(day);
  if (p.start_date && ds < p.start_date) return false;
  if (p.end_date && ds > p.end_date) return false;
  return true;
}

const applies = (p, item) => p.item_ids.includes(item.id) || (item.category_id != null && p.category_ids.includes(item.category_id));

/** The unit price a deal gives (modifiers keep their own price). */
export function dealPrice(p, basePrice, modsPrice) {
  if (p.kind === 'percent') return Math.round(((basePrice + modsPrice) * (100 - p.value)) / 100);
  if (p.kind === 'price') return p.value + modsPrice;
  return basePrice + modsPrice;
}

/**
 * Picks the deal for a menu item right now: the cheapest price deal, else a multi-buy.
 * Returns { promo, unitPrice } (promo null when nothing applies).
 */
export function bestDeal(item, modsPrice, now = new Date(), promos = loadPromotions({ activeOnly: true })) {
  const full = item.price_cents + modsPrice;
  let best = null;
  let bestPrice = full;
  let multi = null;
  for (const p of promos) {
    if (!applies(p, item) || !isRunning(p, now)) continue;
    if (p.kind === 'multibuy') {
      multi ??= p;
      continue;
    }
    const price = Math.max(0, dealPrice(p, item.price_cents, modsPrice));
    if (price < bestPrice) {
      best = p;
      bestPrice = price;
    }
  }
  if (best) return { promo: best, unitPrice: bestPrice };
  if (multi) return { promo: multi, unitPrice: full };
  return { promo: null, unitPrice: full };
}

/**
 * Multi-buy savings on an order: for each multi-buy deal, every (buy + free) units
 * of the lines rung up under it make the cheapest `free` of them free.
 */
export function multibuySavings(lines) {
  const byPromo = new Map();
  for (const l of lines) {
    if (!l.promo_id || l.status === 'void') continue;
    if (!byPromo.has(l.promo_id)) byPromo.set(l.promo_id, []);
    byPromo.get(l.promo_id).push(l);
  }
  let saving = 0;
  for (const [pid, ls] of byPromo) {
    const p = q.get("SELECT * FROM promotions WHERE id = ? AND kind = 'multibuy'", pid);
    if (!p || p.buy_qty < 1 || p.free_qty < 1) continue;
    const units = ls.flatMap((l) => Array(l.qty).fill(l.price_cents)).sort((a, b) => a - b);
    const free = Math.floor(units.length / (p.buy_qty + p.free_qty)) * p.free_qty;
    for (let i = 0; i < free; i++) saving += units[i];
  }
  return saving;
}
