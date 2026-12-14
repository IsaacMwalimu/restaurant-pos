// Inventory: ingredients / stock items and their movement history (manager).
import { Router } from 'express';
import { q, tx, round3 } from '../db.js';
import { badRequest, notFound, reqStr, reqNum, reqInt, optStr, bool, idParam } from '../http.js';
import { moveStock } from '../orders.js';
import { audit } from '../audit.js';

const r = Router();

r.get('/', (_req, res) => {
  res.json(
    q.all(`
      SELECT s.*,
        CASE WHEN s.qty <= 0 THEN 'out' WHEN s.qty <= s.reorder_level THEN 'low' ELSE 'ok' END AS state,
        (SELECT COUNT(*) FROM recipes WHERE stock_item_id = s.id) AS used_in
      FROM stock_items s ORDER BY s.active DESC, s.name`),
  );
});

r.get('/movements', (req, res) => {
  const sid = req.query.stock_item_id ? idParam(req.query.stock_item_id) : null;
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  res.json(
    q.all(
      `SELECT m.*, s.name AS stock_name, s.unit, u.name AS user_name
       FROM stock_movements m JOIN stock_items s ON s.id = m.stock_item_id LEFT JOIN users u ON u.id = m.user_id
       WHERE (? IS NULL OR m.stock_item_id = ?)
       ORDER BY m.id DESC LIMIT ?`,
      sid,
      sid,
      limit,
    ),
  );
});

function stockInput(body) {
  return {
    name: reqStr(body.name, 'Name', { max: 60 }),
    unit: reqStr(body.unit || 'pcs', 'Unit', { max: 12 }),
    reorder_level: reqNum(body.reorder_level ?? 0, 'Reorder level', { min: 0 }),
    cost_cents: reqInt(body.cost_cents ?? 0, 'Unit cost', { min: 0 }),
    active: body.active === undefined ? 1 : bool(body.active) ? 1 : 0,
  };
}

r.post('/', (req, res) => {
  const s = stockInput(req.body);
  const opening = reqNum(req.body.qty ?? 0, 'Opening quantity', { min: 0 });
  const id = tx(() => {
    const row = q.run(
      'INSERT INTO stock_items (name, unit, qty, reorder_level, cost_cents, active) VALUES (?, ?, 0, ?, ?, ?)',
      s.name, s.unit, s.reorder_level, s.cost_cents, s.active,
    );
    if (opening > 0) moveStock(row.id, opening, 'opening', null, req.user.id);
    return row.id;
  });
  res.status(201).json({ id });
});

r.patch('/:id', (req, res) => {
  const id = idParam(req.params.id);
  const s = stockInput(req.body);
  const row = q.run(
    'UPDATE stock_items SET name = ?, unit = ?, reorder_level = ?, cost_cents = ?, active = ? WHERE id = ?',
    s.name, s.unit, s.reorder_level, s.cost_cents, s.active, id,
  );
  if (!row.changes) throw notFound('Stock item not found');
  res.json({ ok: true });
});

const REASONS = ['restock', 'waste', 'count', 'adjustment'];

/**
 * mode 'add'    — received stock (restock)
 * mode 'remove' — waste / spoilage
 * mode 'set'    — physical count; records the difference
 */
r.post('/:id/adjust', (req, res) => {
  const id = idParam(req.params.id);
  const mode = req.body.mode;
  if (!['add', 'remove', 'set'].includes(mode)) throw badRequest('Unknown adjustment');
  const qty = reqNum(req.body.qty, 'Quantity', { min: mode === 'set' ? 0 : 0.0001 });
  const reason = REASONS.includes(req.body.reason)
    ? req.body.reason
    : { add: 'restock', remove: 'waste', set: 'count' }[mode];
  const note = optStr(req.body.note, 'Note', { max: 200 });

  const result = tx(() => {
    const item = q.get('SELECT * FROM stock_items WHERE id = ?', id);
    if (!item) throw notFound('Stock item not found');
    const change = mode === 'add' ? qty : mode === 'remove' ? -qty : round3(qty - item.qty);
    if (change === 0) return item;
    // Restocking with a cost updates the stored unit cost (weighted with what's on hand).
    if (mode === 'add' && req.body.cost_cents !== undefined && req.body.cost_cents !== null && req.body.cost_cents !== '') {
      const unit = reqInt(req.body.cost_cents, 'Unit cost', { min: 0 });
      const onHand = Math.max(0, item.qty);
      const avg = Math.round((onHand * item.cost_cents + qty * unit) / (onHand + qty));
      q.run('UPDATE stock_items SET cost_cents = ? WHERE id = ?', avg, id);
    }
    moveStock(id, change, reason, null, req.user.id, note);
    if (reason !== 'restock') {
      const action = reason === 'waste' ? 'stock.waste' : reason === 'count' ? 'stock.count' : 'stock.adjusted';
      const verb = reason === 'waste' ? 'Wrote off' : reason === 'count' ? 'Counted' : 'Adjusted';
      const what = mode === 'set'
        ? `${item.name}: ${round3(item.qty)} → ${round3(qty)} ${item.unit} (${change > 0 ? '+' : ''}${round3(change)})`
        : `${round3(Math.abs(change))} ${item.unit} of ${item.name}`;
      audit(req, action, `${verb} ${what}${note ? ` — ${note}` : ''}`, {
        amount_cents: Math.round(Math.abs(change) * item.cost_cents) || null,
        details: { stock_item_id: id, change, note },
      });
    }
    return q.get('SELECT * FROM stock_items WHERE id = ?', id);
  });
  res.json(result);
});

export default r;
