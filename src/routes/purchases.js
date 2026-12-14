// Suppliers and purchase orders. Receiving a purchase adds the stock and
// updates each item's unit cost (weighted average).
import { Router } from 'express';
import { q, tx, NOW, round3 } from '../db.js';
import { badRequest, notFound, reqStr, optStr, reqInt, reqNum, optInt, bool, idParam } from '../http.js';
import { moveStock } from '../orders.js';

// ---- Suppliers ------------------------------------------------------------------

export const suppliers = Router();

suppliers.get('/', (_req, res) => {
  res.json(q.all(`
    SELECT s.*,
      (SELECT COUNT(*) FROM purchase_orders WHERE supplier_id = s.id AND status != 'cancelled') AS orders,
      (SELECT COALESCE(SUM(total_cents), 0) FROM purchase_orders WHERE supplier_id = s.id AND status = 'received' AND paid = 0) AS unpaid_cents
    FROM suppliers s ORDER BY s.active DESC, s.name`));
});

function supplierInput(b) {
  return {
    name: reqStr(b.name, 'Name', { max: 80 }),
    phone: optStr(b.phone, 'Phone', { max: 30 }),
    email: optStr(b.email, 'Email', { max: 80 }),
    note: optStr(b.note, 'Note', { max: 300 }),
    active: b.active === undefined ? 1 : bool(b.active) ? 1 : 0,
  };
}

suppliers.post('/', (req, res) => {
  const s = supplierInput(req.body);
  const r = q.run('INSERT INTO suppliers (name, phone, email, note, active) VALUES (?, ?, ?, ?, ?)', s.name, s.phone, s.email, s.note, s.active);
  res.status(201).json({ id: r.id });
});

suppliers.patch('/:id', (req, res) => {
  const s = supplierInput(req.body);
  const r = q.run('UPDATE suppliers SET name = ?, phone = ?, email = ?, note = ?, active = ? WHERE id = ?', s.name, s.phone, s.email, s.note, s.active, idParam(req.params.id));
  if (!r.changes) throw notFound('Supplier not found');
  res.json({ ok: true });
});

// ---- Purchase orders --------------------------------------------------------------

export const purchases = Router();

function loadPO(id) {
  const po = q.get(
    `SELECT p.*, s.name AS supplier_name, s.phone AS supplier_phone, u.name AS created_by_name, rb.name AS received_by_name
     FROM purchase_orders p LEFT JOIN suppliers s ON s.id = p.supplier_id
     LEFT JOIN users u ON u.id = p.created_by LEFT JOIN users rb ON rb.id = p.received_by WHERE p.id = ?`,
    id,
  );
  if (!po) throw notFound('Purchase order not found');
  po.items = q.all(
    `SELECT pi.*, st.name, st.unit FROM purchase_items pi JOIN stock_items st ON st.id = pi.stock_item_id WHERE pi.po_id = ? ORDER BY pi.id`,
    id,
  );
  return po;
}

purchases.get('/', (req, res) => {
  const status = ['draft', 'ordered', 'received', 'cancelled'].includes(req.query.status) ? req.query.status : null;
  res.json(q.all(
    `SELECT p.id, p.status, p.reference, p.total_cents, p.paid, p.created_at, p.ordered_at, p.received_at,
            s.name AS supplier_name, (SELECT COUNT(*) FROM purchase_items WHERE po_id = p.id) AS lines
     FROM purchase_orders p LEFT JOIN suppliers s ON s.id = p.supplier_id
     WHERE (? IS NULL OR p.status = ?) ORDER BY p.id DESC LIMIT 300`,
    status, status,
  ));
});

purchases.get('/:id', (req, res) => res.json(loadPO(idParam(req.params.id))));

function poInput(b) {
  const supplierId = optInt(b.supplier_id, 'Supplier', { min: 1 });
  if (supplierId && !q.get('SELECT id FROM suppliers WHERE id = ?', supplierId)) throw badRequest('Supplier not found');
  const items = (Array.isArray(b.items) ? b.items : []).map((l) => {
    const sid = reqInt(l.stock_item_id, 'Stock item', { min: 1 });
    if (!q.get('SELECT id FROM stock_items WHERE id = ?', sid)) throw badRequest('Stock item not found');
    return {
      stock_item_id: sid,
      qty: reqNum(l.qty, 'Quantity', { min: 0.0001 }),
      unit_cost_cents: reqInt(l.unit_cost_cents ?? 0, 'Unit cost', { min: 0 }),
    };
  });
  if (!items.length) throw badRequest('Add at least one item');
  return {
    supplier_id: supplierId,
    reference: optStr(b.reference, 'Reference', { max: 60 }),
    note: optStr(b.note, 'Note', { max: 300 }),
    items,
    total: Math.round(items.reduce((s, l) => s + l.qty * l.unit_cost_cents, 0)),
  };
}

function saveItems(poId, items) {
  q.run('DELETE FROM purchase_items WHERE po_id = ?', poId);
  for (const l of items) {
    q.run('INSERT INTO purchase_items (po_id, stock_item_id, qty, unit_cost_cents) VALUES (?, ?, ?, ?)', poId, l.stock_item_id, l.qty, l.unit_cost_cents);
  }
}

purchases.post('/', (req, res) => {
  const po = poInput(req.body);
  const id = tx(() => {
    const r = q.run(
      'INSERT INTO purchase_orders (supplier_id, reference, note, total_cents, created_by) VALUES (?, ?, ?, ?, ?)',
      po.supplier_id, po.reference, po.note, po.total, req.user.id,
    );
    saveItems(r.id, po.items);
    return r.id;
  });
  res.status(201).json(loadPO(id));
});

purchases.patch('/:id', (req, res) => {
  const id = idParam(req.params.id);
  const po = poInput(req.body);
  tx(() => {
    const cur = loadPO(id);
    if (!['draft', 'ordered'].includes(cur.status)) throw badRequest(`A ${cur.status} purchase cannot be edited`);
    q.run('UPDATE purchase_orders SET supplier_id = ?, reference = ?, note = ?, total_cents = ? WHERE id = ?', po.supplier_id, po.reference, po.note, po.total, id);
    saveItems(id, po.items);
  });
  res.json(loadPO(id));
});

purchases.post('/:id/status', (req, res) => {
  const id = idParam(req.params.id);
  const status = req.body.status;
  tx(() => {
    const cur = loadPO(id);
    if (status === 'ordered') {
      if (cur.status !== 'draft') throw badRequest('Only drafts can be marked as ordered');
      q.run(`UPDATE purchase_orders SET status = 'ordered', ordered_at = ${NOW} WHERE id = ?`, id);
    } else if (status === 'cancelled') {
      if (!['draft', 'ordered'].includes(cur.status)) throw badRequest('Only drafts or ordered purchases can be cancelled');
      q.run("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ?", id);
    } else throw badRequest('Unknown status');
  });
  res.json(loadPO(id));
});

purchases.post('/:id/receive', (req, res) => {
  const id = idParam(req.params.id);
  tx(() => {
    const po = loadPO(id);
    if (!['draft', 'ordered'].includes(po.status)) throw badRequest(`This purchase is already ${po.status}`);
    for (const l of po.items) {
      const s = q.get('SELECT qty, cost_cents FROM stock_items WHERE id = ?', l.stock_item_id);
      const onHand = Math.max(0, s.qty);
      const newCost = onHand + l.qty > 0
        ? Math.round((onHand * s.cost_cents + l.qty * l.unit_cost_cents) / (onHand + l.qty))
        : l.unit_cost_cents;
      q.run('UPDATE stock_items SET cost_cents = ? WHERE id = ?', newCost, l.stock_item_id);
      moveStock(l.stock_item_id, round3(l.qty), 'purchase', null, req.user.id, `Purchase #${id}${po.reference ? ` (${po.reference})` : ''}`, l.unit_cost_cents);
    }
    q.run(`UPDATE purchase_orders SET status = 'received', received_at = ${NOW}, received_by = ? WHERE id = ?`, req.user.id, id);
  });
  res.json(loadPO(id));
});

purchases.post('/:id/paid', (req, res) => {
  const id = idParam(req.params.id);
  loadPO(id);
  q.run('UPDATE purchase_orders SET paid = ? WHERE id = ?', bool(req.body.paid) ? 1 : 0, id);
  res.json(loadPO(id));
});
