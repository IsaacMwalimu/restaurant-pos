// Menu (categories, items, modifiers, recipes, photos, deals), dining tables and the POS bootstrap payload.
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { q, tx, UPLOAD_DIR } from '../db.js';
import { badRequest, notFound, reqStr, reqInt, reqNum, optInt, optStr, bool, idParam } from '../http.js';
import { getSettings } from '../settings.js';
import { currentShift, shiftSummary } from '../orders.js';
import { audit } from '../audit.js';
import { loadPromotions } from '../promotions.js';

const fmt = (c) => (c / 100).toFixed(2);

const STOCK_STATE = `
  CASE
    WHEN EXISTS (SELECT 1 FROM recipes r JOIN stock_items s ON s.id = r.stock_item_id
                 WHERE r.menu_item_id = m.id AND s.qty < r.qty) THEN 'out'
    WHEN EXISTS (SELECT 1 FROM recipes r JOIN stock_items s ON s.id = r.stock_item_id
                 WHERE r.menu_item_id = m.id AND s.qty <= s.reorder_level) THEN 'low'
    ELSE 'ok'
  END`;

function groupLinks() {
  const map = new Map();
  for (const r of q.all('SELECT menu_item_id, group_id FROM menu_item_modifier_groups ORDER BY sort, group_id')) {
    if (!map.has(r.menu_item_id)) map.set(r.menu_item_id, []);
    map.get(r.menu_item_id).push(r.group_id);
  }
  return map;
}

function modifierGroups(activeOnly, withRecipes = false) {
  const groups = q.all(`SELECT * FROM modifier_groups ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort, name`);
  const mods = q.all(`SELECT * FROM modifiers ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort, id`);
  if (withRecipes) {
    const rec = q.all(`SELECT r.modifier_id, r.stock_item_id, r.qty, s.name, s.unit, s.cost_cents
                       FROM modifier_recipes r JOIN stock_items s ON s.id = r.stock_item_id ORDER BY s.name`);
    for (const m of mods) m.recipe = rec.filter((r) => r.modifier_id === m.id);
  }
  for (const g of groups) g.modifiers = mods.filter((m) => m.group_id === g.id);
  return groups;
}

/** Everything the POS screen needs in one request. */
export function bootstrap(_req, res) {
  const links = groupLinks();
  const items = q.all(`
    SELECT m.id, m.category_id, m.name, m.price_cents, m.kitchen, m.icon, m.image, m.favourite,
           ${STOCK_STATE} AS stock_state
    FROM menu_items m LEFT JOIN categories c ON c.id = m.category_id
    WHERE m.active = 1 AND (c.id IS NULL OR c.active = 1)
    ORDER BY c.sort, c.name, m.sort, m.name`);
  for (const it of items) it.group_ids = links.get(it.id) || [];
  res.json({
    settings: getSettings(),
    categories: q.all('SELECT id, name, color, sort FROM categories WHERE active = 1 ORDER BY sort, name'),
    items,
    modifier_groups: modifierGroups(true),
    promotions: loadPromotions({ activeOnly: true }),
    tables: q.all('SELECT id, name, seats FROM dining_tables WHERE active = 1 ORDER BY sort, name'),
    shift: shiftSummary(currentShift()),
  });
}

// ---- Menu (manager) ---------------------------------------------------------

export const menu = Router();

menu.get('/', (_req, res) => {
  const links = groupLinks();
  const items = q.all(`
    SELECT m.*, c.name AS category_name, ${STOCK_STATE} AS stock_state
    FROM menu_items m LEFT JOIN categories c ON c.id = m.category_id
    ORDER BY c.sort, c.name, m.sort, m.name`);
  const recipes = q.all(`
    SELECT r.menu_item_id, r.stock_item_id, r.qty, s.name, s.unit, s.cost_cents
    FROM recipes r JOIN stock_items s ON s.id = r.stock_item_id ORDER BY s.name`);
  for (const it of items) {
    it.recipe = recipes.filter((r) => r.menu_item_id === it.id);
    it.group_ids = links.get(it.id) || [];
  }
  res.json({
    categories: q.all('SELECT * FROM categories ORDER BY sort, name'),
    items,
    modifier_groups: modifierGroups(false, true),
    promotions: loadPromotions(),
  });
});

function categoryInput(body) {
  const color = String(body.color || '#868e96');
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw badRequest('Colour must look like #aabbcc');
  return {
    name: reqStr(body.name, 'Name', { max: 40 }),
    color,
    sort: optInt(body.sort, 'Sort order') ?? 0,
    active: body.active === undefined ? 1 : bool(body.active) ? 1 : 0,
  };
}

menu.post('/categories', (req, res) => {
  const c = categoryInput(req.body);
  const r = q.run('INSERT INTO categories (name, color, sort, active) VALUES (?, ?, ?, ?)', c.name, c.color, c.sort, c.active);
  res.status(201).json({ id: r.id });
});

menu.patch('/categories/:id', (req, res) => {
  const id = idParam(req.params.id);
  const c = categoryInput(req.body);
  const r = q.run('UPDATE categories SET name = ?, color = ?, sort = ?, active = ? WHERE id = ?', c.name, c.color, c.sort, c.active, id);
  if (!r.changes) throw notFound('Category not found');
  res.json({ ok: true });
});

function itemInput(body) {
  const categoryId = optInt(body.category_id, 'Category', { min: 1 });
  if (categoryId && !q.get('SELECT id FROM categories WHERE id = ?', categoryId)) throw badRequest('Category not found');
  const recipe = Array.isArray(body.recipe) ? body.recipe : [];
  const seen = new Set();
  const lines = recipe.map((line) => {
    const sid = reqInt(line.stock_item_id, 'Ingredient', { min: 1 });
    if (seen.has(sid)) throw badRequest('Each ingredient can only appear once in a recipe');
    seen.add(sid);
    if (!q.get('SELECT id FROM stock_items WHERE id = ?', sid)) throw badRequest('Ingredient not found');
    return { stock_item_id: sid, qty: reqNum(line.qty, 'Ingredient quantity', { min: 0.0001 }) };
  });
  const groupIds = [...new Set((Array.isArray(body.group_ids) ? body.group_ids : []).map((g) => reqInt(g, 'Option group', { min: 1 })))];
  for (const g of groupIds) if (!q.get('SELECT id FROM modifier_groups WHERE id = ?', g)) throw badRequest('Option group not found');
  const icon = optStr(body.icon, 'Icon', { max: 16 });
  return {
    category_id: categoryId,
    name: reqStr(body.name, 'Name', { max: 60 }),
    price_cents: reqInt(body.price_cents, 'Price', { min: 0 }),
    kitchen: body.kitchen === undefined ? 1 : bool(body.kitchen) ? 1 : 0,
    active: body.active === undefined ? 1 : bool(body.active) ? 1 : 0,
    favourite: bool(body.favourite) ? 1 : 0,
    sort: optInt(body.sort, 'Sort order') ?? 0,
    icon,
    recipe: lines,
    group_ids: groupIds,
  };
}

function saveLinks(menuItemId, it) {
  q.run('DELETE FROM recipes WHERE menu_item_id = ?', menuItemId);
  for (const l of it.recipe) {
    q.run('INSERT INTO recipes (menu_item_id, stock_item_id, qty) VALUES (?, ?, ?)', menuItemId, l.stock_item_id, l.qty);
  }
  q.run('DELETE FROM menu_item_modifier_groups WHERE menu_item_id = ?', menuItemId);
  it.group_ids.forEach((g, i) => {
    q.run('INSERT INTO menu_item_modifier_groups (menu_item_id, group_id, sort) VALUES (?, ?, ?)', menuItemId, g, i);
  });
}

menu.post('/items', (req, res) => {
  const it = itemInput(req.body);
  const id = tx(() => {
    const r = q.run(
      'INSERT INTO menu_items (category_id, name, price_cents, kitchen, active, sort, icon, favourite) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      it.category_id, it.name, it.price_cents, it.kitchen, it.active, it.sort, it.icon, it.favourite,
    );
    saveLinks(r.id, it);
    audit(req, 'menu.item_created', `Added ${it.name} to the menu at ${fmt(it.price_cents)}`, { amount_cents: it.price_cents, details: { menu_item_id: r.id } });
    return r.id;
  });
  res.status(201).json({ id });
});

menu.patch('/items/:id', (req, res) => {
  const id = idParam(req.params.id);
  const it = itemInput(req.body);
  tx(() => {
    const before = q.get('SELECT * FROM menu_items WHERE id = ?', id);
    if (!before) throw notFound('Menu item not found');
    const oldRecipe = JSON.stringify(q.all('SELECT stock_item_id, qty FROM recipes WHERE menu_item_id = ? ORDER BY stock_item_id', id));
    q.run(
      'UPDATE menu_items SET category_id = ?, name = ?, price_cents = ?, kitchen = ?, active = ?, sort = ?, icon = ?, favourite = ? WHERE id = ?',
      it.category_id, it.name, it.price_cents, it.kitchen, it.active, it.sort, it.icon, it.favourite, id,
    );
    saveLinks(id, it);
    if (before.price_cents !== it.price_cents) {
      audit(req, 'menu.price_changed', `${it.name}: price ${fmt(before.price_cents)} → ${fmt(it.price_cents)}`, {
        amount_cents: it.price_cents - before.price_cents, details: { menu_item_id: id, from: before.price_cents, to: it.price_cents },
      });
    }
    const newRecipe = JSON.stringify(q.all('SELECT stock_item_id, qty FROM recipes WHERE menu_item_id = ? ORDER BY stock_item_id', id));
    const other = [
      before.name !== it.name && `renamed from ${before.name}`,
      before.active !== it.active && (it.active ? 'shown on the till' : 'hidden from the till'),
      oldRecipe !== newRecipe && 'recipe changed',
    ].filter(Boolean);
    if (other.length) audit(req, 'menu.item_updated', `${it.name}: ${other.join(', ')}`, { details: { menu_item_id: id } });
  });
  res.json({ ok: true });
});

menu.post('/items/:id/favourite', (req, res) => {
  const id = idParam(req.params.id);
  q.run('UPDATE menu_items SET favourite = ? WHERE id = ?', bool(req.body.favourite) ? 1 : 0, id);
  res.json({ ok: true });
});

// Photos arrive as a small data URL (the browser resizes them first).
const removeUpload = (name) => {
  if (name && /^[\w.-]+$/.test(name)) fs.rmSync(path.join(UPLOAD_DIR, name), { force: true });
};

menu.post('/items/:id/image', (req, res) => {
  const id = idParam(req.params.id);
  const item = q.get('SELECT * FROM menu_items WHERE id = ?', id);
  if (!item) throw notFound('Menu item not found');
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.data_url || ''));
  if (!m) throw badRequest('Upload a JPEG, PNG or WebP image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 600 * 1024) throw badRequest('That photo is too large');
  const name = `item-${id}-${crypto.randomBytes(4).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
  q.run('UPDATE menu_items SET image = ? WHERE id = ?', name, id);
  removeUpload(item.image);
  res.json({ image: name });
});

menu.delete('/items/:id/image', (req, res) => {
  const id = idParam(req.params.id);
  const item = q.get('SELECT * FROM menu_items WHERE id = ?', id);
  if (!item) throw notFound('Menu item not found');
  q.run('UPDATE menu_items SET image = NULL WHERE id = ?', id);
  removeUpload(item.image);
  res.json({ ok: true });
});

// ---- Modifier groups ----------------------------------------------------------

function groupInput(body) {
  const minSel = reqInt(body.min_select ?? 0, 'Minimum choices', { min: 0, max: 20 });
  const maxSel = reqInt(body.max_select ?? 1, 'Maximum choices', { min: 0, max: 20 });
  if (maxSel > 0 && minSel > maxSel) throw badRequest('Minimum choices cannot be more than the maximum');
  const mods = (Array.isArray(body.modifiers) ? body.modifiers : []).map((m, i) => {
    const name = reqStr(m.name, 'Option name', { max: 40 });
    const seen = new Set();
    const recipe = (Array.isArray(m.recipe) ? m.recipe : []).map((r) => {
      const sid = reqInt(r.stock_item_id, 'Ingredient', { min: 1 });
      if (seen.has(sid)) throw badRequest(`“${name}” lists the same ingredient twice`);
      seen.add(sid);
      if (!q.get('SELECT id FROM stock_items WHERE id = ?', sid)) throw badRequest('Ingredient not found');
      const qty = reqNum(r.qty, `Ingredient quantity for “${name}”`, { min: -100000, max: 100000 });
      if (qty === 0) throw badRequest(`Ingredient quantities for “${name}” cannot be 0`);
      return { stock_item_id: sid, qty };
    });
    return {
      id: m.id ? reqInt(m.id, 'Option', { min: 1 }) : null,
      name,
      price_cents: reqInt(m.price_cents ?? 0, 'Option price', { min: -10_000_000, max: 10_000_000 }),
      active: m.active === undefined ? 1 : bool(m.active) ? 1 : 0,
      sort: i,
      recipe,
    };
  });
  if (!mods.length) throw badRequest('Add at least one option');
  return {
    name: reqStr(body.name, 'Group name', { max: 40 }),
    min_select: minSel,
    max_select: maxSel,
    sort: optInt(body.sort, 'Order') ?? 0,
    active: body.active === undefined ? 1 : bool(body.active) ? 1 : 0,
    modifiers: mods,
  };
}

function saveGroup(id, g) {
  const keep = [];
  for (const m of g.modifiers) {
    let mid;
    if (m.id && q.get('SELECT id FROM modifiers WHERE id = ? AND group_id = ?', m.id, id)) {
      q.run('UPDATE modifiers SET name = ?, price_cents = ?, active = ?, sort = ? WHERE id = ?', m.name, m.price_cents, m.active, m.sort, m.id);
      mid = m.id;
    } else {
      mid = q.run('INSERT INTO modifiers (group_id, name, price_cents, active, sort) VALUES (?, ?, ?, ?, ?)', id, m.name, m.price_cents, m.active, m.sort).id;
    }
    keep.push(mid);
    q.run('DELETE FROM modifier_recipes WHERE modifier_id = ?', mid);
    for (const r of m.recipe) q.run('INSERT INTO modifier_recipes (modifier_id, stock_item_id, qty) VALUES (?, ?, ?)', mid, r.stock_item_id, r.qty);
  }
  // Order lines keep their own copy of option names, so removed options can be deleted.
  q.run(`DELETE FROM modifiers WHERE group_id = ? AND id NOT IN (${keep.map(() => '?').join(',')})`, id, ...keep);
}

menu.post('/modifier-groups', (req, res) => {
  const g = groupInput(req.body);
  const id = tx(() => {
    const r = q.run('INSERT INTO modifier_groups (name, min_select, max_select, sort, active) VALUES (?, ?, ?, ?, ?)', g.name, g.min_select, g.max_select, g.sort, g.active);
    saveGroup(r.id, g);
    audit(req, 'menu.options_changed', `Added option group ${g.name}: ${g.modifiers.map((m) => m.name).join(', ')}`, { details: { group_id: r.id } });
    return r.id;
  });
  res.status(201).json({ id });
});

menu.patch('/modifier-groups/:id', (req, res) => {
  const id = idParam(req.params.id);
  const g = groupInput(req.body);
  tx(() => {
    const r = q.run('UPDATE modifier_groups SET name = ?, min_select = ?, max_select = ?, sort = ?, active = ? WHERE id = ?', g.name, g.min_select, g.max_select, g.sort, g.active, id);
    if (!r.changes) throw notFound('Option group not found');
    saveGroup(id, g);
    audit(req, 'menu.options_changed', `Edited option group ${g.name}: ${g.modifiers.map((m) => `${m.name}${m.price_cents ? ` ${m.price_cents > 0 ? '+' : ''}${fmt(m.price_cents)}` : ''}`).join(', ')}`, { details: { group_id: id } });
  });
  res.json({ ok: true });
});

menu.delete('/modifier-groups/:id', (req, res) => {
  const id = idParam(req.params.id);
  const g = q.get('SELECT * FROM modifier_groups WHERE id = ?', id);
  q.run('DELETE FROM modifier_groups WHERE id = ?', id);
  if (g) audit(req, 'menu.options_changed', `Deleted option group ${g.name}`, { details: { group_id: id } });
  res.json({ ok: true });
});

// ---- Deals (happy hour, multi-buys) --------------------------------------------

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function promoInput(body) {
  const kind = body.kind;
  if (!['percent', 'price', 'multibuy'].includes(kind)) throw badRequest('Choose the type of deal');
  const out = {
    name: reqStr(body.name, 'Deal name', { max: 40 }),
    kind,
    value: 0,
    buy_qty: 0,
    free_qty: 0,
    days: [...new Set(String(body.days ?? '0123456').replace(/[^0-6]/g, ''))].sort().join(''),
    start_time: optStr(body.start_time, 'Start time', { max: 5 }),
    end_time: optStr(body.end_time, 'End time', { max: 5 }),
    start_date: optStr(body.start_date, 'Start date', { max: 10 }),
    end_date: optStr(body.end_date, 'End date', { max: 10 }),
    active: body.active === undefined ? 1 : bool(body.active) ? 1 : 0,
  };
  if (kind === 'percent') out.value = reqInt(body.value, 'Percent off', { min: 1, max: 100 });
  if (kind === 'price') out.value = reqInt(body.value, 'Deal price', { min: 0 });
  if (kind === 'multibuy') {
    out.buy_qty = reqInt(body.buy_qty, 'Buy', { min: 1, max: 20 });
    out.free_qty = reqInt(body.free_qty, 'Free', { min: 1, max: 20 });
  }
  if (!out.days) throw badRequest('Choose at least one day');
  for (const t of [out.start_time, out.end_time]) if (t && !TIME_RE.test(t)) throw badRequest('Times must look like 17:00');
  if ((out.start_time && !out.end_time) || (!out.start_time && out.end_time)) throw badRequest('Give both a start and an end time, or neither');
  if (out.start_time && out.start_time === out.end_time) throw badRequest('The start and end times are the same');
  for (const d of [out.start_date, out.end_date]) if (d && !DATE_RE.test(d)) throw badRequest('Dates must be YYYY-MM-DD');
  if (out.start_date && out.end_date && out.end_date < out.start_date) throw badRequest('The end date is before the start date');
  const ids = (list, field) => [...new Set((Array.isArray(list) ? list : []).map((x) => reqInt(x, field, { min: 1 })))];
  out.item_ids = ids(body.item_ids, 'Item');
  out.category_ids = ids(body.category_ids, 'Category');
  if (!out.item_ids.length && !out.category_ids.length) throw badRequest('Choose the items or categories the deal applies to');
  return out;
}

function savePromo(id, p) {
  q.run('DELETE FROM promotion_targets WHERE promotion_id = ?', id);
  for (const t of p.item_ids) q.run("INSERT INTO promotion_targets (promotion_id, kind, target_id) VALUES (?, 'item', ?)", id, t);
  for (const t of p.category_ids) q.run("INSERT INTO promotion_targets (promotion_id, kind, target_id) VALUES (?, 'category', ?)", id, t);
}

const promoSummary = (p) =>
  `${p.name} (${p.kind === 'percent' ? `${p.value}% off` : p.kind === 'price' ? `now ${fmt(p.value)}` : `buy ${p.buy_qty} get ${p.free_qty} free`}` +
  `${p.start_time ? `, ${p.start_time}–${p.end_time}` : ''}${p.active ? '' : ', paused'})`;

menu.get('/promotions', (_req, res) => res.json(loadPromotions()));

menu.post('/promotions', (req, res) => {
  const p = promoInput(req.body);
  const id = tx(() => {
    const r = q.run(
      `INSERT INTO promotions (name, kind, value, buy_qty, free_qty, days, start_time, end_time, start_date, end_date, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.name, p.kind, p.value, p.buy_qty, p.free_qty, p.days, p.start_time, p.end_time, p.start_date, p.end_date, p.active,
    );
    savePromo(r.id, p);
    audit(req, 'promo.saved', `Created deal ${promoSummary(p)}`, { details: { promotion_id: r.id } });
    return r.id;
  });
  res.status(201).json({ id });
});

menu.patch('/promotions/:id', (req, res) => {
  const id = idParam(req.params.id);
  const p = promoInput(req.body);
  tx(() => {
    const r = q.run(
      `UPDATE promotions SET name = ?, kind = ?, value = ?, buy_qty = ?, free_qty = ?, days = ?, start_time = ?, end_time = ?,
         start_date = ?, end_date = ?, active = ? WHERE id = ?`,
      p.name, p.kind, p.value, p.buy_qty, p.free_qty, p.days, p.start_time, p.end_time, p.start_date, p.end_date, p.active, id,
    );
    if (!r.changes) throw notFound('Deal not found');
    savePromo(id, p);
    audit(req, 'promo.saved', `Updated deal ${promoSummary(p)}`, { details: { promotion_id: id } });
  });
  res.json({ ok: true });
});

menu.delete('/promotions/:id', (req, res) => {
  const id = idParam(req.params.id);
  tx(() => {
    const p = q.get('SELECT * FROM promotions WHERE id = ?', id);
    if (!p) throw notFound('Deal not found');
    const open = q.get(
      "SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.promo_id = ? AND o.status = 'open'", id,
    ).n;
    if (open) throw badRequest('Open bills have items on this deal. Pause it instead, or delete it once those bills are paid.');
    q.run('DELETE FROM promotions WHERE id = ?', id);
    audit(req, 'promo.deleted', `Deleted deal ${p.name}`, { details: { promotion_id: id } });
  });
  res.json({ ok: true });
});

// ---- Dining tables (manager) ------------------------------------------------

export const tables = Router();

tables.get('/', (_req, res) => {
  res.json(q.all('SELECT * FROM dining_tables ORDER BY sort, name'));
});

function tableInput(body) {
  return {
    name: reqStr(body.name, 'Name', { max: 30 }),
    seats: reqInt(body.seats ?? 4, 'Seats', { min: 1, max: 100 }),
    sort: optInt(body.sort, 'Sort order') ?? 0,
    active: body.active === undefined ? 1 : bool(body.active) ? 1 : 0,
  };
}

tables.post('/', (req, res) => {
  const t = tableInput(req.body);
  const r = q.run('INSERT INTO dining_tables (name, seats, sort, active) VALUES (?, ?, ?, ?)', t.name, t.seats, t.sort, t.active);
  res.status(201).json({ id: r.id });
});

tables.patch('/:id', (req, res) => {
  const id = idParam(req.params.id);
  const t = tableInput(req.body);
  if (!t.active && q.get("SELECT id FROM orders WHERE table_id = ? AND status = 'open'", id)) {
    throw badRequest('This table has an open order — close it before hiding the table');
  }
  const r = q.run('UPDATE dining_tables SET name = ?, seats = ?, sort = ?, active = ? WHERE id = ?', t.name, t.seats, t.sort, t.active, id);
  if (!r.changes) throw notFound('Table not found');
  res.json({ ok: true });
});
