// Order lifecycle: open → (items, kitchen, payments) → paid | void.
import { q, tx, NOW, round3 } from './db.js';
import { badRequest, notFound, reqInt, optInt, optStr, reqStr, dateParam } from './http.js';
import { getSettings } from './settings.js';
import { audit } from './audit.js';
import { bestDeal, multibuySavings } from './promotions.js';

export const PAYMENT_METHODS = ['cash', 'card', 'mobile', 'account'];

const ORDER_SELECT = `
  SELECT o.*, t.name AS table_name, u.name AS user_name,
         c.name AS customer_name, c.phone AS customer_phone,
         cb.name AS closed_by_name, vb.name AS voided_by_name, db.name AS discount_by_name,
         sw.name AS service_waived_by_name
  FROM orders o
  LEFT JOIN dining_tables t ON t.id = o.table_id
  LEFT JOIN users u  ON u.id  = o.user_id
  LEFT JOIN customers c ON c.id = o.customer_id
  LEFT JOIN users cb ON cb.id = o.closed_by
  LEFT JOIN users vb ON vb.id = o.voided_by
  LEFT JOIN users db ON db.id = o.discount_by
  LEFT JOIN users sw ON sw.id = o.service_waived_by`;

const fmt = (cents) => (cents / 100).toFixed(2);
const lineLabel = (l) => `${l.qty}× ${l.name}${l.modifiers?.length ? ` (${l.modifiers.map((m) => m.name).join(', ')})` : ''}`;

const parseMods = (row) => {
  row.modifiers = row.modifiers ? JSON.parse(row.modifiers) : [];
  return row;
};

export function currentShift() {
  return q.get("SELECT * FROM shifts WHERE status = 'open' ORDER BY id DESC LIMIT 1") || null;
}

export function loadOrder(id) {
  const order = q.get(`${ORDER_SELECT} WHERE o.id = ?`, id);
  if (!order) throw notFound('Order not found');
  order.items = q.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', id).map(parseMods);
  order.payments = q.all(
    `SELECT p.*, u.name AS user_name, c.name AS customer_name
     FROM payments p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN customers c ON c.id = p.customer_id
     WHERE p.order_id = ? ORDER BY p.id`,
    id,
  );
  order.paid_cents = order.payments.reduce((sum, p) => sum + p.amount_cents, 0);
  order.balance_cents = order.total_cents - order.paid_cents;
  order.change_cents = order.payments.reduce((sum, p) => sum + p.change_cents, 0);
  order.tip_cents = order.payments.reduce((sum, p) => sum + (p.tip_cents || 0), 0);
  return order;
}

function getOpen(id) {
  const order = q.get('SELECT * FROM orders WHERE id = ?', id);
  if (!order) throw notFound('Order not found');
  if (order.status !== 'open') {
    throw badRequest(`Order #${id} is already ${order.status === 'paid' ? 'paid' : 'voided'}`);
  }
  return order;
}

/** The service charge rate an order gets under the current settings (0 = none). */
export function serviceRateFor(order) {
  const s = getSettings();
  const rate = Number(s.service_charge_rate) || 0;
  if (rate <= 0 || order.service_waived_by) return 0;
  if (s.service_charge_dine_in_only === '1' && order.type !== 'dine_in') return 0;
  const minGuests = Number(s.service_charge_min_guests) || 0;
  if (minGuests > 0 && (order.guests || 0) < minGuests) return 0;
  return rate;
}

/**
 * Recomputes the bill from its lines:
 *   subtotal − deal savings − discount = net; + service charge; tax on top or included.
 */
export function recalc(orderId) {
  const s = getSettings();
  const order = q.get('SELECT * FROM orders WHERE id = ?', orderId);
  const lines = q.all("SELECT * FROM order_items WHERE order_id = ? AND status != 'void'", orderId);
  const subtotal = lines.reduce((sum, l) => sum + l.price_cents * l.qty, 0);
  const promo = Math.min(subtotal, multibuySavings(lines));
  const afterPromo = subtotal - promo;
  let discount = 0;
  if (order.discount_type === 'percent') discount = Math.round((afterPromo * order.discount_value) / 100);
  else if (order.discount_type === 'amount') discount = Math.min(order.discount_value, afterPromo);

  const net = afterPromo - discount;
  const serviceRate = serviceRateFor(order);
  const service = Math.round((net * serviceRate) / 100);
  const rate = Number(s.tax_rate) || 0;
  let tax;
  let total;
  if (s.tax_inclusive === '1') {
    total = net + service;
    tax = Math.round((total * rate) / (100 + rate));
  } else {
    tax = Math.round(((net + service) * rate) / 100);
    total = net + service + tax;
  }

  const { paid } = q.get('SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM payments WHERE order_id = ?', orderId);
  if (total < paid) {
    throw badRequest('The total cannot drop below what has already been paid. Remove a payment first.');
  }
  q.run(
    `UPDATE orders SET subtotal_cents = ?, promo_cents = ?, discount_cents = ?, service_rate = ?, service_cents = ?,
       tax_cents = ?, total_cents = ?, updated_at = ${NOW} WHERE id = ?`,
    subtotal,
    promo,
    discount,
    serviceRate,
    service,
    tax,
    total,
    orderId,
  );
}

// ---- Listing ---------------------------------------------------------------

export function listOpen() {
  return q.all(`
    SELECT o.id, o.type, o.table_id, o.label, o.guests, o.total_cents, o.created_at,
           t.name AS table_name, u.name AS user_name,
           (SELECT COALESCE(SUM(qty), 0) FROM order_items WHERE order_id = o.id AND status != 'void') AS item_count,
           (SELECT COUNT(*) FROM order_items WHERE order_id = o.id AND status = 'pending') AS pending_count,
           (SELECT COALESCE(SUM(amount_cents), 0) FROM payments WHERE order_id = o.id) AS paid_cents
    FROM orders o
    LEFT JOIN dining_tables t ON t.id = o.table_id
    LEFT JOIN users u ON u.id = o.user_id
    WHERE o.status = 'open'
    ORDER BY o.created_at, o.id`);
}

export function history(query) {
  const today = q.get("SELECT date('now','localtime') AS d").d;
  const from = dateParam(query.from) ?? today;
  const to = dateParam(query.to) ?? from;
  const where = ["o.created_at >= ? AND o.created_at < date(?, '+1 day')"];
  const params = [from, to];
  if (['open', 'paid', 'void'].includes(query.status)) {
    where.push('o.status = ?');
    params.push(query.status);
  }
  const search = (query.q || '').trim();
  if (search) {
    if (/^#?\d+$/.test(search)) {
      where.push('o.id = ?');
      params.push(Number(search.replace('#', '')));
    } else {
      where.push('(t.name LIKE ? OR o.label LIKE ? OR c.name LIKE ? OR u.name LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
  }
  return q.all(
    `SELECT o.id, o.type, o.status, o.label, o.total_cents, o.created_at, o.closed_at,
            t.name AS table_name, u.name AS user_name, c.name AS customer_name,
            (SELECT GROUP_CONCAT(DISTINCT method) FROM payments WHERE order_id = o.id) AS methods
     FROM orders o
     LEFT JOIN dining_tables t ON t.id = o.table_id
     LEFT JOIN users u ON u.id = o.user_id
     LEFT JOIN customers c ON c.id = o.customer_id
     WHERE ${where.join(' AND ')}
     ORDER BY o.id DESC
     LIMIT 500`,
    ...params,
  );
}

// ---- Create / update -------------------------------------------------------

function assertTableFree(tableId, excludeOrderId = 0) {
  const table = q.get('SELECT * FROM dining_tables WHERE id = ? AND active = 1', tableId);
  if (!table) throw badRequest('Table not found');
  const busy = q.get("SELECT id FROM orders WHERE table_id = ? AND status = 'open' AND id != ?", tableId, excludeOrderId);
  if (busy) {
    throw badRequest(`${table.name} already has an open order (#${busy.id})`, 'TABLE_BUSY', { order_id: busy.id });
  }
}

function assertCustomer(id) {
  const c = q.get('SELECT id FROM customers WHERE id = ? AND active = 1', id);
  if (!c) throw badRequest('Customer not found');
}

export function createOrder(body, user) {
  const type = body.type === 'takeaway' ? 'takeaway' : 'dine_in';
  const tableId = type === 'dine_in' ? reqInt(body.table_id, 'Table', { min: 1 }) : null;
  const guests = optInt(body.guests, 'Guests', { min: 1, max: 999 });
  const label = optStr(body.label, 'Name', { max: 60 });
  const customerId = optInt(body.customer_id, 'Customer', { min: 1 });
  return tx(() => {
    if (tableId) assertTableFree(tableId);
    if (customerId) assertCustomer(customerId);
    const r = q.run(
      'INSERT INTO orders (type, table_id, guests, label, customer_id, user_id) VALUES (?, ?, ?, ?, ?, ?)',
      type,
      tableId,
      guests,
      label,
      customerId,
      user.id,
    );
    return loadOrder(r.id);
  });
}

export function updateOrder(id, body) {
  return tx(() => {
    const order = getOpen(id);
    const type = body.type === undefined ? order.type : body.type;
    if (!['dine_in', 'takeaway'].includes(type)) throw badRequest('Unknown order type');

    let tableId = 'table_id' in body ? optInt(body.table_id, 'Table', { min: 1 }) : order.table_id;
    if (type === 'takeaway') tableId = null;
    else if (!tableId) throw badRequest('Choose a table for dine-in orders');
    if (tableId && tableId !== order.table_id) assertTableFree(tableId, id);

    const guests = 'guests' in body ? optInt(body.guests, 'Guests', { min: 1, max: 999 }) : order.guests;
    const label = 'label' in body ? optStr(body.label, 'Name', { max: 60 }) : order.label;
    const customerId = 'customer_id' in body ? optInt(body.customer_id, 'Customer', { min: 1 }) : order.customer_id;
    if (customerId && customerId !== order.customer_id) assertCustomer(customerId);

    q.run(
      `UPDATE orders SET type = ?, table_id = ?, guests = ?, label = ?, customer_id = ?, updated_at = ${NOW} WHERE id = ?`,
      type,
      tableId,
      guests,
      label,
      customerId,
      id,
    );
    recalc(id);
    return loadOrder(id);
  });
}

/** Removes an order that never had anything on it (e.g. a table opened by mistake). */
export function deleteEmptyOrder(id, req) {
  return tx(() => {
    const o = getOpen(id);
    const { n } = q.get('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?', id);
    const { p } = q.get('SELECT COUNT(*) AS p FROM payments WHERE order_id = ?', id);
    if (n > 0 || p > 0) throw badRequest('Only empty orders can be discarded — void it instead');
    q.run('DELETE FROM orders WHERE id = ?', id);
    audit(req, 'order.discarded', `Discarded empty bill #${id}`, { order_id: id, details: { table_id: o.table_id } });
  });
}

// ---- Lines -----------------------------------------------------------------

/**
 * Checks the chosen modifiers against the item's groups (min/max per group) and
 * returns the snapshot stored on the order line.
 */
function resolveModifiers(menuItemId, ids) {
  const groups = q.all(
    `SELECT g.* FROM menu_item_modifier_groups mg JOIN modifier_groups g ON g.id = mg.group_id
     WHERE mg.menu_item_id = ? AND g.active = 1 ORDER BY mg.sort, g.sort, g.id`,
    menuItemId,
  );
  const chosen = [...new Set((Array.isArray(ids) ? ids : []).map((x) => reqInt(x, 'Option', { min: 1 })))];
  const picked = [];
  for (const g of groups) {
    const mods = q.all('SELECT * FROM modifiers WHERE group_id = ? AND active = 1 ORDER BY sort, id', g.id);
    const sel = mods.filter((m) => chosen.includes(m.id));
    if (sel.length < g.min_select) {
      throw badRequest(g.min_select === 1 ? `Choose an option for “${g.name}”` : `Choose at least ${g.min_select} for “${g.name}”`);
    }
    if (g.max_select > 0 && sel.length > g.max_select) {
      throw badRequest(`Choose at most ${g.max_select} for “${g.name}”`);
    }
    for (const m of sel) picked.push({ id: m.id, group: g.name, name: m.name, price_cents: m.price_cents });
  }
  if (picked.length !== chosen.length) throw badRequest('One of the chosen options is not available for this item');
  return picked;
}

export function addItem(orderId, body, user) {
  const menuItemId = reqInt(body.menu_item_id, 'Menu item', { min: 1 });
  const qty = body.qty === undefined ? 1 : reqInt(body.qty, 'Quantity', { min: 1, max: 999 });
  const note = optStr(body.note, 'Note', { max: 200 });
  return tx(() => {
    getOpen(orderId);
    const mi = q.get('SELECT * FROM menu_items WHERE id = ? AND active = 1', menuItemId);
    if (!mi) throw badRequest('That item is no longer on the menu');
    const mods = resolveModifiers(mi.id, body.modifier_ids);
    const modsPrice = mods.reduce((s, m) => s + m.price_cents, 0);
    const basePrice = mi.price_cents + modsPrice;
    const { promo, unitPrice } = bestDeal(mi, modsPrice);
    const modKey = mods.map((m) => m.id).sort((a, b) => a - b).join(',');

    // Tapping the same item (with the same options) again bumps its unsent line.
    const existing = note
      ? null
      : q.get(
          `SELECT id FROM order_items WHERE order_id = ? AND menu_item_id = ? AND status = 'pending'
           AND note IS NULL AND price_cents = ? AND COALESCE(mod_key, '') = ? AND COALESCE(promo_id, 0) = ?
           ORDER BY id DESC LIMIT 1`,
          orderId,
          mi.id,
          unitPrice,
          modKey,
          promo?.id ?? 0,
        );
    if (existing) {
      q.run('UPDATE order_items SET qty = MIN(qty + ?, 999) WHERE id = ?', qty, existing.id);
    } else {
      q.run(
        `INSERT INTO order_items (order_id, menu_item_id, name, price_cents, qty, note, kitchen, user_id, modifiers, mod_key,
           base_price_cents, promo_id, promo_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        orderId,
        mi.id,
        mi.name,
        unitPrice,
        qty,
        note,
        mi.kitchen,
        user.id,
        mods.length ? JSON.stringify(mods.map(({ group, name, price_cents }) => ({ group, name, price_cents }))) : null,
        modKey,
        basePrice,
        promo?.id ?? null,
        promo?.name ?? null,
      );
    }
    recalc(orderId);
    return loadOrder(orderId);
  });
}

function getLine(orderId, itemId) {
  const line = q.get('SELECT * FROM order_items WHERE id = ? AND order_id = ?', itemId, orderId);
  if (!line) throw notFound('Line not found');
  return line;
}

export function updateItem(orderId, itemId, body) {
  return tx(() => {
    getOpen(orderId);
    const line = getLine(orderId, itemId);
    if (line.status !== 'pending') throw badRequest('Items already sent to the kitchen can only be voided');
    const qty = body.qty === undefined ? line.qty : reqInt(body.qty, 'Quantity', { min: 1, max: 999 });
    const note = 'note' in body ? optStr(body.note, 'Note', { max: 200 }) : line.note;
    q.run('UPDATE order_items SET qty = ?, note = ? WHERE id = ?', qty, note, itemId);
    recalc(orderId);
    return loadOrder(orderId);
  });
}

/** Unsent lines are deleted; sent lines are voided and need manager approval. */
export function removeItem(orderId, itemId, body, approve, req) {
  return tx(() => {
    getOpen(orderId);
    const line = parseMods(getLine(orderId, itemId));
    if (line.status === 'void') throw badRequest('Already voided');
    if (line.status === 'pending') {
      q.run('DELETE FROM order_items WHERE id = ?', itemId);
      audit(req, 'order.item_removed', `Removed ${lineLabel(line)} before sending`, { order_id: orderId, amount_cents: line.qty * line.price_cents });
    } else {
      const reason = reqStr(body.reason, 'Reason', { max: 200 });
      const approver = approve();
      q.run(
        "UPDATE order_items SET status = 'void', voided_by = ?, void_reason = ? WHERE id = ?",
        approver.id,
        reason,
        itemId,
      );
      audit(req, 'order.item_voided', `Voided ${lineLabel(line)} after it was sent — ${reason}`, {
        order_id: orderId, amount_cents: line.qty * line.price_cents, approved_by: approver, details: { reason, sent_at: line.sent_at },
      });
    }
    recalc(orderId);
    return loadOrder(orderId);
  });
}

export function sendToKitchen(orderId) {
  return tx(() => {
    getOpen(orderId);
    const sent = q.all("SELECT * FROM order_items WHERE order_id = ? AND status = 'pending' ORDER BY id", orderId).map(parseMods);
    q.run(`UPDATE order_items SET status = 'sent', sent_at = ${NOW} WHERE order_id = ? AND status = 'pending'`, orderId);
    return { order: loadOrder(orderId), sent };
  });
}

export function setDiscount(orderId, body, approve, req) {
  const type = body.type || null;
  if (type !== null && !['percent', 'amount'].includes(type)) throw badRequest('Unknown discount type');
  const value =
    type === 'percent'
      ? reqInt(body.value, 'Percentage', { min: 0, max: 100 })
      : type === 'amount'
        ? reqInt(body.value, 'Amount', { min: 0 })
        : 0;
  const clear = !type || value === 0;
  const reason = clear ? null : reqStr(body.reason, 'Reason', { max: 200 });
  return tx(() => {
    const before = getOpen(orderId);
    const approver = approve();
    q.run(
      'UPDATE orders SET discount_type = ?, discount_value = ?, discount_reason = ?, discount_by = ? WHERE id = ?',
      clear ? null : type,
      clear ? 0 : value,
      reason,
      clear ? null : approver.id,
      orderId,
    );
    recalc(orderId);
    const after = loadOrder(orderId);
    if (clear) {
      if (before.discount_type) audit(req, 'order.discount_removed', `Removed the discount on bill #${orderId}`, { order_id: orderId, approved_by: approver });
    } else {
      audit(req, 'order.discount', `${type === 'percent' ? `${value}%` : fmt(value)} discount on bill #${orderId} — ${reason}`, {
        order_id: orderId, amount_cents: after.discount_cents, approved_by: approver, details: { type, value, reason },
      });
    }
    return after;
  });
}

/** Removes (waives) or restores the service charge on a bill. Removing needs a manager. */
export function setServiceCharge(orderId, body, approve, req) {
  const waive = !!body.waive;
  return tx(() => {
    const order = getOpen(orderId);
    if (waive) {
      if (order.service_waived_by) return loadOrder(orderId);
      const reason = optStr(body.reason, 'Reason', { max: 200 });
      const approver = approve();
      const removed = order.service_cents;
      q.run('UPDATE orders SET service_waived_by = ? WHERE id = ?', approver.id, orderId);
      recalc(orderId);
      audit(req, 'order.service_waived', `Removed the service charge on bill #${orderId}${reason ? ` — ${reason}` : ''}`, {
        order_id: orderId, amount_cents: removed, approved_by: approver, details: { reason },
      });
    } else {
      q.run('UPDATE orders SET service_waived_by = NULL WHERE id = ?', orderId);
      recalc(orderId);
      audit(req, 'order.service_restored', `Added the service charge back on bill #${orderId}`, { order_id: orderId });
    }
    return loadOrder(orderId);
  });
}

// ---- Payments & closing ----------------------------------------------------

export function customerBalance(customerId) {
  return q.get(
    'SELECT COALESCE(SUM(amount_cents), 0) AS b FROM account_transactions WHERE customer_id = ?',
    customerId,
  ).b;
}

/** Changes a stock level and records the movement with the unit cost at that moment. */
function moveStock(stockItemId, change, reason, orderId, userId, note = null, costCents = null) {
  change = round3(change);
  q.run('UPDATE stock_items SET qty = round(qty + ?, 3) WHERE id = ?', change, stockItemId);
  const { qty, cost_cents } = q.get('SELECT qty, cost_cents FROM stock_items WHERE id = ?', stockItemId);
  q.run(
    'INSERT INTO stock_movements (stock_item_id, change, qty_after, reason, order_id, user_id, note, cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    stockItemId,
    change,
    qty,
    reason,
    orderId,
    userId,
    note,
    costCents ?? cost_cents,
  );
}
export { moveStock };

function closeOrder(orderId, user) {
  q.run(`UPDATE order_items SET status = 'sent', sent_at = ${NOW} WHERE order_id = ? AND status = 'pending'`, orderId);
  q.run(`UPDATE orders SET status = 'paid', closed_at = ${NOW}, closed_by = ?, updated_at = ${NOW} WHERE id = ?`, user.id, orderId);
  for (const [sid, used] of stockUsage(orderId)) moveStock(sid, -used, 'sale', orderId, user.id);
}

/**
 * Ingredients an order uses: each line's recipe plus the recipes of its chosen
 * options. An option can also use less of something (e.g. oat milk instead of
 * milk); a line never gives stock back, so each ingredient is floored at zero per line.
 */
export function stockUsage(orderId) {
  const lines = q.all("SELECT id, menu_item_id, qty, mod_key FROM order_items WHERE order_id = ? AND status != 'void'", orderId);
  const total = new Map();
  for (const l of lines) {
    const per = new Map();
    for (const r of q.all('SELECT stock_item_id, qty FROM recipes WHERE menu_item_id = ?', l.menu_item_id)) {
      per.set(r.stock_item_id, (per.get(r.stock_item_id) || 0) + r.qty);
    }
    const modIds = String(l.mod_key || '').split(',').filter(Boolean).map(Number);
    for (const mid of modIds) {
      for (const r of q.all('SELECT stock_item_id, qty FROM modifier_recipes WHERE modifier_id = ?', mid)) {
        per.set(r.stock_item_id, (per.get(r.stock_item_id) || 0) + r.qty);
      }
    }
    for (const [sid, qty] of per) {
      if (qty > 0) total.set(sid, round3((total.get(sid) || 0) + qty * l.qty));
    }
  }
  return total;
}

export function addPayment(orderId, body, user) {
  const method = body.method;
  if (!PAYMENT_METHODS.includes(method)) throw badRequest('Choose a payment method');
  const reference = optStr(body.reference, 'Reference', { max: 60 });

  return tx(() => {
    const row = getOpen(orderId);
    const order = loadOrder(orderId);
    if (!order.items.some((i) => i.status !== 'void')) throw badRequest('The order has no items');
    const balance = order.balance_cents;
    if (balance <= 0) throw badRequest('Nothing left to pay');

    let amount;
    let tendered = null;
    let change = 0;
    let customerId = null;
    // A tip is on top of the bill: it never counts towards the balance.
    const tip = body.tip_cents == null || body.tip_cents === '' ? 0 : reqInt(body.tip_cents, 'Tip', { min: 0, max: 100_000_000 });
    if (tip && getSettings().tips_enabled !== '1') throw badRequest('Tips are turned off in Settings');
    if (tip && method === 'account') throw badRequest('Tips cannot be charged to a customer account');

    if (method === 'cash') {
      // amount_cents (optional) is the share being paid, e.g. one person's part of an equal split.
      tendered = reqInt(body.tendered_cents ?? body.amount_cents, 'Cash received', { min: 1 });
      const share = body.tendered_cents !== undefined && body.amount_cents !== undefined
        ? reqInt(body.amount_cents, 'Amount', { min: 1 })
        : tendered;
      amount = Math.min(share, tendered, balance);
      if (tip > tendered - amount) throw badRequest('The cash received does not cover the bill and the tip');
      change = tendered - amount - tip;
    } else {
      amount = reqInt(body.amount_cents, 'Amount', { min: 1 });
      if (amount > balance) throw badRequest('Amount is more than the balance due');
    }

    if (method === 'mobile' && !reference) throw badRequest('Enter the mobile money transaction code');

    const shift = currentShift();
    if (method === 'cash' && !shift && getSettings().require_shift_for_cash === '1') {
      throw badRequest('Open a shift before taking cash', 'NO_SHIFT');
    }

    if (method === 'account') {
      customerId = optInt(body.customer_id, 'Customer', { min: 1 }) ?? row.customer_id;
      if (!customerId) throw badRequest('Choose a customer to charge');
      const c = q.get('SELECT * FROM customers WHERE id = ? AND active = 1', customerId);
      if (!c) throw badRequest('Customer not found');
      if (c.credit_limit_cents <= 0) throw badRequest(`${c.name} is not set up for credit`);
      const owed = customerBalance(customerId);
      if (owed + amount > c.credit_limit_cents) {
        const available = Math.max(0, c.credit_limit_cents - owed);
        throw badRequest(`Over ${c.name}'s credit limit. Available credit: ${(available / 100).toFixed(2)}`);
      }
    }

    const p = q.run(
      `INSERT INTO payments (order_id, method, amount_cents, tendered_cents, change_cents, reference, customer_id, user_id, shift_id, tip_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      orderId,
      method,
      amount,
      tendered,
      change,
      reference,
      customerId,
      user.id,
      shift?.id ?? null,
      tip,
    );

    if (method === 'account') {
      q.run(
        `INSERT INTO account_transactions (customer_id, amount_cents, kind, order_id, payment_id, user_id)
         VALUES (?, ?, 'charge', ?, ?, ?)`,
        customerId,
        amount,
        orderId,
        p.id,
        user.id,
      );
      if (!row.customer_id) q.run('UPDATE orders SET customer_id = ? WHERE id = ?', customerId, orderId);
    }

    if (amount === balance) closeOrder(orderId, user);
    const result = loadOrder(orderId);
    result.last_change_cents = change;
    return result;
  });
}

export function removePayment(orderId, paymentId, approve, req) {
  return tx(() => {
    getOpen(orderId);
    const p = q.get('SELECT * FROM payments WHERE id = ? AND order_id = ?', paymentId, orderId);
    if (!p) throw notFound('Payment not found');
    const approver = approve();
    q.run('DELETE FROM account_transactions WHERE payment_id = ?', paymentId);
    q.run('DELETE FROM payments WHERE id = ?', paymentId);
    audit(req, 'order.payment_removed', `Removed a ${p.method} payment of ${fmt(p.amount_cents)} from bill #${orderId}${p.reference ? ` (${p.reference})` : ''}`, {
      order_id: orderId, amount_cents: p.amount_cents, approved_by: approver,
      details: { method: p.method, reference: p.reference, tip_cents: p.tip_cents, taken_at: p.created_at, taken_by: p.user_id },
    });
    return loadOrder(orderId);
  });
}

/** Closes an order whose balance is already zero (e.g. fully discounted). */
export function closeZero(orderId, user) {
  return tx(() => {
    getOpen(orderId);
    const order = loadOrder(orderId);
    if (!order.items.some((i) => i.status !== 'void')) throw badRequest('The order has no items');
    if (order.balance_cents > 0) throw badRequest('There is still a balance to pay');
    closeOrder(orderId, user);
    return loadOrder(orderId);
  });
}

export function voidOrder(orderId, body, approve, user, req) {
  const reason = reqStr(body.reason, 'Reason', { max: 200 });
  return tx(() => {
    const order = q.get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order) throw notFound('Order not found');
    if (order.status === 'void') throw badRequest('Order is already voided');
    if (order.status === 'open') {
      const { p } = q.get('SELECT COUNT(*) AS p FROM payments WHERE order_id = ?', orderId);
      if (p > 0) throw badRequest('Remove the payments on this order before voiding it');
    }
    const approver = approve();

    if (order.status === 'paid') {
      // Refund: put ingredients back and reverse any credit charged to a customer.
      const used = q.all(
        "SELECT stock_item_id AS sid, -SUM(change) AS qty FROM stock_movements WHERE order_id = ? AND reason = 'sale' GROUP BY stock_item_id",
        orderId,
      );
      for (const u of used) if (u.qty) moveStock(u.sid, u.qty, 'void_return', orderId, user.id);
      const charges = q.all(
        "SELECT customer_id, SUM(amount_cents) AS amt FROM account_transactions WHERE order_id = ? AND kind IN ('charge','reversal') GROUP BY customer_id",
        orderId,
      );
      // Cash handed back comes out of the open drawer.
      const { cash } = q.get("SELECT COALESCE(SUM(amount_cents + tip_cents), 0) AS cash FROM payments WHERE order_id = ? AND method = 'cash'", orderId);
      const shift = currentShift();
      if (cash > 0 && shift) {
        q.run(
          `INSERT INTO cash_movements (shift_id, type, amount_cents, reason, order_id, user_id, approved_by)
           VALUES (?, 'out', ?, ?, ?, ?, ?)`,
          shift.id, cash, `Refund for order #${orderId}`, orderId, user.id, approver.id,
        );
      }
      for (const c of charges) {
        if (c.amt > 0) {
          q.run(
            `INSERT INTO account_transactions (customer_id, amount_cents, kind, order_id, user_id, note)
             VALUES (?, ?, 'reversal', ?, ?, ?)`,
            c.customer_id,
            -c.amt,
            orderId,
            approver.id,
            `Order #${orderId} voided`,
          );
        }
      }
    }

    q.run(
      `UPDATE orders SET status = 'void', voided_at = ${NOW}, voided_by = ?, void_reason = ?, updated_at = ${NOW} WHERE id = ?`,
      approver.id,
      reason,
      orderId,
    );
    const paid = order.status === 'paid';
    audit(req, paid ? 'order.refunded' : 'order.voided', `${paid ? 'Refunded paid' : 'Voided'} bill #${orderId} — ${reason}`, {
      order_id: orderId, amount_cents: order.total_cents, approved_by: approver, details: { reason, was: order.status },
    });
    return loadOrder(orderId);
  });
}

// ---- Kitchen ---------------------------------------------------------------

export function kitchenQueue() {
  const items = q.all(
    `SELECT oi.id, oi.order_id, oi.name, oi.qty, oi.note, oi.sent_at, oi.modifiers
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE oi.status = 'sent' AND oi.kitchen = 1 AND oi.kitchen_done_at IS NULL
       AND o.status != 'void' AND oi.sent_at >= datetime('now','localtime','-1 day')
     ORDER BY oi.sent_at, oi.id`,
  );
  const byOrder = new Map();
  for (const it of items) {
    if (!byOrder.has(it.order_id)) {
      const o = q.get(
        `SELECT o.id, o.type, o.label, o.status, t.name AS table_name, u.name AS user_name
         FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id LEFT JOIN users u ON u.id = o.user_id
         WHERE o.id = ?`,
        it.order_id,
      );
      byOrder.set(it.order_id, { ...o, first_sent_at: it.sent_at, items: [] });
    }
    byOrder.get(it.order_id).items.push(parseMods(it));
  }
  return [...byOrder.values()];
}

// ---- Split, transfer & merge -------------------------------------------------

/**
 * Moves whole lines or part quantities to another order.
 * target: { order_id } | { table_id } (that table's open bill, or a new one) | { new: true } (a separate bill, same table)
 */
export function moveItems(orderId, body, user, req) {
  const lines = Array.isArray(body.items) ? body.items : [];
  if (!lines.length) throw badRequest('Choose the items to move');
  const target = body.target || {};
  return tx(() => {
    const src = getOpen(orderId);
    let targetId;
    if (target.order_id) {
      targetId = reqInt(target.order_id, 'Target order', { min: 1 });
      if (targetId === orderId) throw badRequest('Choose a different bill');
      getOpen(targetId);
    } else if (target.table_id) {
      const tableId = reqInt(target.table_id, 'Table', { min: 1 });
      if (!q.get('SELECT id FROM dining_tables WHERE id = ? AND active = 1', tableId)) throw badRequest('Table not found');
      const existing = q.get("SELECT id FROM orders WHERE table_id = ? AND status = 'open' AND id != ? ORDER BY id LIMIT 1", tableId, orderId);
      targetId = existing?.id ?? q.run(
        "INSERT INTO orders (type, table_id, user_id) VALUES ('dine_in', ?, ?)", tableId, user.id,
      ).id;
    } else if (target.new) {
      targetId = q.run(
        'INSERT INTO orders (type, table_id, label, guests, user_id) VALUES (?, ?, ?, NULL, ?)',
        src.type, src.table_id, optStr(target.label, 'Name', { max: 60 }) ?? src.label, user.id,
      ).id;
    } else {
      throw badRequest('Choose where to move the items');
    }

    const moved = [];
    for (const l of lines) {
      const line = getLine(orderId, reqInt(l.id, 'Line', { min: 1 }));
      if (line.status === 'void') throw badRequest('Voided items cannot be moved');
      const n = l.qty === undefined ? line.qty : reqInt(l.qty, 'Quantity', { min: 1, max: line.qty });
      moved.push(`${n}× ${line.name}`);
      if (n === line.qty) {
        q.run('UPDATE order_items SET order_id = ? WHERE id = ?', targetId, line.id);
      } else {
        q.run('UPDATE order_items SET qty = qty - ? WHERE id = ?', n, line.id);
        q.run(
          `INSERT INTO order_items (order_id, menu_item_id, name, price_cents, qty, note, kitchen, status, user_id,
             created_at, sent_at, kitchen_done_at, modifiers, mod_key, base_price_cents, promo_id, promo_name)
           SELECT ?, menu_item_id, name, price_cents, ?, note, kitchen, status, user_id,
             created_at, sent_at, kitchen_done_at, modifiers, mod_key, base_price_cents, promo_id, promo_name
           FROM order_items WHERE id = ?`,
          targetId, n, line.id,
        );
      }
    }
    recalc(orderId);
    recalc(targetId);
    audit(req, 'order.moved', `Moved ${moved.join(', ')} from bill #${orderId} to #${targetId}`, { order_id: orderId, details: { target_id: targetId } });

    // A bill left with nothing on it disappears.
    const { n: left } = q.get('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?', orderId);
    const { p } = q.get('SELECT COUNT(*) AS p FROM payments WHERE order_id = ?', orderId);
    let source = null;
    if (left === 0 && p === 0) q.run('DELETE FROM orders WHERE id = ?', orderId);
    else source = loadOrder(orderId);
    return { source, target: loadOrder(targetId) };
  });
}

/** Moves everything from source onto target and removes the source bill. */
export function mergeOrders(targetId, body, req) {
  const sourceId = reqInt(body.source_order_id, 'Bill to merge', { min: 1 });
  if (sourceId === targetId) throw badRequest('Choose a different bill');
  return tx(() => {
    getOpen(targetId);
    const src = getOpen(sourceId);
    const { p } = q.get('SELECT COUNT(*) AS p FROM payments WHERE order_id = ?', sourceId);
    if (p > 0) throw badRequest(`Bill #${sourceId} has payments — remove them before merging`);
    q.run('UPDATE order_items SET order_id = ? WHERE order_id = ?', targetId, sourceId);
    if (src.guests) q.run('UPDATE orders SET guests = COALESCE(guests, 0) + ? WHERE id = ?', src.guests, targetId);
    q.run('DELETE FROM orders WHERE id = ?', sourceId);
    recalc(targetId);
    audit(req, 'order.merged', `Merged bill #${sourceId} into #${targetId}`, { order_id: targetId, details: { source_id: sourceId } });
    return loadOrder(targetId);
  });
}

// ---- Shifts -------------------------------------------------------------------

export function shiftSummary(shift) {
  if (!shift) return null;
  const pay = q.all(
    'SELECT method, COUNT(*) AS count, SUM(amount_cents) AS amount_cents, SUM(tip_cents) AS tip_cents FROM payments WHERE shift_id = ? GROUP BY method',
    shift.id,
  );
  const tipsByStaff = q.all(
    `SELECT u.name, SUM(p.tip_cents) AS tip_cents, COUNT(*) AS count
     FROM payments p JOIN orders o ON o.id = p.order_id LEFT JOIN users u ON u.id = o.user_id
     WHERE p.shift_id = ? AND p.tip_cents > 0 AND o.status = 'paid' GROUP BY o.user_id ORDER BY tip_cents DESC`,
    shift.id,
  );
  const repay = q.all(
    `SELECT method, COUNT(*) AS count, -SUM(amount_cents) AS amount_cents FROM account_transactions
     WHERE shift_id = ? AND kind = 'repayment' GROUP BY method`,
    shift.id,
  );
  const movements = q.all(
    `SELECT m.*, u.name AS user_name, a.name AS approved_by_name FROM cash_movements m
     LEFT JOIN users u ON u.id = m.user_id LEFT JOIN users a ON a.id = m.approved_by
     WHERE m.shift_id = ? ORDER BY m.id`,
    shift.id,
  );
  const orders = q.get(
    `SELECT COUNT(DISTINCT p.order_id) AS n FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.shift_id = ? AND o.status = 'paid'`,
    shift.id,
  ).n;
  const cashSales = pay.find((x) => x.method === 'cash')?.amount_cents ?? 0;
  const cashTips = pay.find((x) => x.method === 'cash')?.tip_cents ?? 0;
  const cashRepay = repay.find((x) => x.method === 'cash')?.amount_cents ?? 0;
  const cashIn = movements.filter((m) => m.type === 'in').reduce((s, m) => s + m.amount_cents, 0);
  const cashOut = movements.filter((m) => m.type === 'out').reduce((s, m) => s + m.amount_cents, 0);
  const expected = shift.opening_float_cents + cashSales + cashTips + cashRepay + cashIn - cashOut;
  const names = q.get(
    'SELECT (SELECT name FROM users WHERE id = ?) AS opened_by_name, (SELECT name FROM users WHERE id = ?) AS closed_by_name',
    shift.opened_by, shift.closed_by,
  );
  return {
    ...shift,
    ...names,
    payments: pay,
    repayments: repay,
    movements,
    orders,
    total_sales_cents: pay.reduce((s, x) => s + x.amount_cents, 0),
    tips_cents: pay.reduce((s, x) => s + (x.tip_cents || 0), 0),
    tips_by_staff: tipsByStaff,
    cash: { float_cents: shift.opening_float_cents, sales_cents: cashSales, tips_cents: cashTips, repayments_cents: cashRepay, in_cents: cashIn, out_cents: cashOut, expected_cents: expected },
    variance_cents: shift.counted_cents == null ? null : shift.counted_cents - (shift.expected_cents ?? expected),
  };
}

export function bumpKitchen(orderId, itemId = null) {
  if (itemId) {
    q.run(
      `UPDATE order_items SET kitchen_done_at = ${NOW} WHERE id = ? AND order_id = ? AND kitchen_done_at IS NULL`,
      itemId,
      orderId,
    );
  } else {
    q.run(
      `UPDATE order_items SET kitchen_done_at = ${NOW}
       WHERE order_id = ? AND status = 'sent' AND kitchen = 1 AND kitchen_done_at IS NULL`,
      orderId,
    );
  }
}
