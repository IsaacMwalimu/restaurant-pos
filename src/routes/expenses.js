// Running costs. Cash paid from the till drawer is also recorded as cash out on the open shift.
import { Router } from 'express';
import { q, tx } from '../db.js';
import { badRequest, notFound, reqStr, optStr, reqInt, optInt, bool, idParam, dateParam } from '../http.js';
import { currentShift } from '../orders.js';
import { audit } from '../audit.js';

const r = Router();

export const DEFAULT_CATEGORIES = ['Rent', 'Wages', 'Electricity & water', 'Gas & fuel', 'Transport', 'Repairs', 'Cleaning supplies', 'Marketing', 'Licences & fees', 'Other'];
const METHODS = ['cash', 'mobile', 'card', 'bank'];

r.get('/categories', (_req, res) => {
  const used = q.all('SELECT DISTINCT category FROM expenses ORDER BY category').map((x) => x.category);
  res.json([...new Set([...DEFAULT_CATEGORIES, ...used])]);
});

r.get('/', (req, res) => {
  const today = q.get("SELECT date('now','localtime') AS d").d;
  const from = dateParam(req.query.from) ?? today.slice(0, 8) + '01';
  const to = dateParam(req.query.to) ?? today;
  res.json(q.all(
    `SELECT e.*, u.name AS user_name, s.name AS supplier_name,
       (SELECT status FROM shifts WHERE id = e.shift_id) AS shift_status
     FROM expenses e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN suppliers s ON s.id = e.supplier_id
     WHERE e.expense_date BETWEEN ? AND ? AND (? = '' OR e.category = ?)
     ORDER BY e.expense_date DESC, e.id DESC`,
    from, to, req.query.category || '', req.query.category || '',
  ));
});

function input(b) {
  const method = METHODS.includes(b.method) ? b.method : 'cash';
  const supplierId = optInt(b.supplier_id, 'Supplier', { min: 1 });
  return {
    expense_date: dateParam(b.expense_date) ?? q.get("SELECT date('now','localtime') AS d").d,
    category: reqStr(b.category, 'Category', { max: 40 }),
    description: optStr(b.description, 'Description', { max: 200 }),
    amount_cents: reqInt(b.amount_cents, 'Amount', { min: 1 }),
    method,
    supplier_id: supplierId,
    from_drawer: method === 'cash' && bool(b.from_drawer),
  };
}

r.post('/', (req, res) => {
  const e = input(req.body);
  const id = tx(() => {
    let shiftId = null;
    if (e.from_drawer) {
      const shift = currentShift();
      if (!shift) throw badRequest('Open a shift to pay from the till drawer', 'NO_SHIFT');
      shiftId = shift.id;
    }
    const row = q.run(
      `INSERT INTO expenses (expense_date, category, description, amount_cents, method, supplier_id, shift_id, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      e.expense_date, e.category, e.description, e.amount_cents, e.method, e.supplier_id, shiftId, req.user.id,
    );
    if (shiftId) {
      q.run(
        `INSERT INTO cash_movements (shift_id, type, amount_cents, reason, expense_id, user_id, approved_by)
         VALUES (?, 'out', ?, ?, ?, ?, ?)`,
        shiftId, e.amount_cents, `Expense: ${e.category}${e.description ? ` — ${e.description}` : ''}`, row.id, req.user.id, req.user.id,
      );
    }
    audit(req, 'expense.created', `Expense ${e.category}${e.description ? ` — ${e.description}` : ''}: ${(e.amount_cents / 100).toFixed(2)}${shiftId ? ' paid from the till' : ''}`, {
      amount_cents: e.amount_cents, details: { expense_id: row.id, method: e.method, from_drawer: !!shiftId },
    });
    return row.id;
  });
  res.status(201).json({ id });
});

r.patch('/:id', (req, res) => {
  const id = idParam(req.params.id);
  const e = input(req.body);
  tx(() => {
    const cur = q.get('SELECT * FROM expenses WHERE id = ?', id);
    if (!cur) throw notFound('Expense not found');
    if (cur.shift_id && cur.amount_cents !== e.amount_cents) {
      throw badRequest('This was paid from the till drawer — delete it and record it again to change the amount');
    }
    q.run(
      'UPDATE expenses SET expense_date = ?, category = ?, description = ?, amount_cents = ?, method = ?, supplier_id = ? WHERE id = ?',
      e.expense_date, e.category, e.description, e.amount_cents, cur.shift_id ? 'cash' : e.method, e.supplier_id, id,
    );
  });
  res.json({ ok: true });
});

r.delete('/:id', (req, res) => {
  const id = idParam(req.params.id);
  tx(() => {
    const cur = q.get('SELECT * FROM expenses WHERE id = ?', id);
    if (!cur) throw notFound('Expense not found');
    if (cur.shift_id) {
      const shift = q.get('SELECT status FROM shifts WHERE id = ?', cur.shift_id);
      if (shift?.status === 'closed') throw badRequest('This was paid from a drawer whose shift is already closed, so it cannot be deleted');
      q.run('DELETE FROM cash_movements WHERE expense_id = ?', id);
    }
    q.run('DELETE FROM expenses WHERE id = ?', id);
    audit(req, 'expense.deleted', `Deleted expense ${cur.category}${cur.description ? ` — ${cur.description}` : ''} (${cur.expense_date}): ${(cur.amount_cents / 100).toFixed(2)}`, {
      amount_cents: cur.amount_cents, details: cur,
    });
  });
  res.json({ ok: true });
});

export default r;
