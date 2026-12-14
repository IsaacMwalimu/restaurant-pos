// Customers & credit accounts. Anyone can look up / add customers and take
// repayments; only managers can change credit limits.
import { Router } from 'express';
import { q, tx } from '../db.js';
import { atLeast } from '../auth.js';
import { badRequest, forbidden, notFound, reqStr, optStr, reqInt, bool, idParam } from '../http.js';
import { customerBalance, currentShift } from '../orders.js';
import { getSettings } from '../settings.js';
import { audit } from '../audit.js';

const r = Router();

const BALANCE = '(SELECT COALESCE(SUM(amount_cents), 0) FROM account_transactions WHERE customer_id = c.id)';

r.get('/', (req, res) => {
  const search = (req.query.q || '').trim();
  const includeInactive = req.query.all === '1';
  const like = `%${search}%`;
  res.json(
    q.all(
      `SELECT c.*, ${BALANCE} AS balance_cents FROM customers c
       WHERE (? = 1 OR c.active = 1) AND (? = '' OR c.name LIKE ? OR c.phone LIKE ?)
       ORDER BY c.active DESC, c.name LIMIT 300`,
      includeInactive ? 1 : 0,
      search,
      like,
      like,
    ),
  );
});

r.get('/:id', (req, res) => {
  const id = idParam(req.params.id);
  const c = q.get(`SELECT c.*, ${BALANCE} AS balance_cents FROM customers c WHERE c.id = ?`, id);
  if (!c) throw notFound('Customer not found');
  c.transactions = q.all(
    `SELECT a.*, u.name AS user_name FROM account_transactions a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.customer_id = ? ORDER BY a.id DESC LIMIT 300`,
    id,
  );
  res.json(c);
});

function customerInput(body, user) {
  const out = {
    name: reqStr(body.name, 'Name', { max: 80 }),
    phone: optStr(body.phone, 'Phone', { max: 30 }),
    note: optStr(body.note, 'Note', { max: 300 }),
  };
  if (body.credit_limit_cents !== undefined) {
    if (!atLeast(user, 'manager') && Number(body.credit_limit_cents) > 0) {
      throw forbidden('Only a manager can set a credit limit');
    }
    out.credit_limit_cents = reqInt(body.credit_limit_cents, 'Credit limit', { min: 0 });
  }
  if (body.active !== undefined) out.active = bool(body.active) ? 1 : 0;
  return out;
}

r.post('/', (req, res) => {
  const c = customerInput(req.body, req.user);
  const row = q.run(
    'INSERT INTO customers (name, phone, note, credit_limit_cents) VALUES (?, ?, ?, ?)',
    c.name, c.phone, c.note, c.credit_limit_cents ?? 0,
  );
  res.status(201).json(q.get(`SELECT c.*, 0 AS balance_cents FROM customers c WHERE id = ?`, row.id));
});

r.patch('/:id', (req, res) => {
  if (!atLeast(req.user, 'manager')) throw forbidden('Only a manager can edit customers');
  const id = idParam(req.params.id);
  const existing = q.get('SELECT * FROM customers WHERE id = ?', id);
  if (!existing) throw notFound('Customer not found');
  const c = customerInput(req.body, req.user);
  q.run(
    'UPDATE customers SET name = ?, phone = ?, note = ?, credit_limit_cents = ?, active = ? WHERE id = ?',
    c.name, c.phone, c.note,
    c.credit_limit_cents ?? existing.credit_limit_cents,
    c.active ?? existing.active,
    id,
  );
  if (c.credit_limit_cents != null && c.credit_limit_cents !== existing.credit_limit_cents) {
    audit(req, 'customer.credit_limit', `${c.name}: credit limit ${(existing.credit_limit_cents / 100).toFixed(2)} → ${(c.credit_limit_cents / 100).toFixed(2)}`, {
      amount_cents: c.credit_limit_cents, details: { customer_id: id, from: existing.credit_limit_cents },
    });
  }
  res.json({ ok: true });
});

const REPAY_METHODS = ['cash', 'card', 'mobile'];

r.post('/:id/repay', (req, res) => {
  const id = idParam(req.params.id);
  const amount = reqInt(req.body.amount_cents, 'Amount', { min: 1 });
  const method = req.body.method;
  if (!REPAY_METHODS.includes(method)) throw badRequest('Choose how the customer paid');
  const reference = optStr(req.body.reference, 'Reference', { max: 60 });
  if (method === 'mobile' && !reference) throw badRequest('Enter the mobile money transaction code');
  tx(() => {
    if (!q.get('SELECT id FROM customers WHERE id = ?', id)) throw notFound('Customer not found');
    const owed = customerBalance(id);
    if (amount > owed) throw badRequest(`The customer only owes ${(owed / 100).toFixed(2)}`);
    const shift = currentShift();
    if (method === 'cash' && !shift && getSettings().require_shift_for_cash === '1') {
      throw badRequest('Open a shift before taking cash', 'NO_SHIFT');
    }
    q.run(
      `INSERT INTO account_transactions (customer_id, amount_cents, kind, method, reference, user_id, shift_id)
       VALUES (?, ?, 'repayment', ?, ?, ?, ?)`,
      id, -amount, method, reference, req.user.id, shift?.id ?? null,
    );
    const name = q.get('SELECT name FROM customers WHERE id = ?', id).name;
    audit(req, 'customer.repayment', `${name} paid ${(amount / 100).toFixed(2)} off their account by ${method}${reference ? ` (${reference})` : ''}`, {
      amount_cents: amount, details: { customer_id: id, method, reference },
    });
  });
  res.json({ ok: true, balance_cents: customerBalance(id) });
});

export default r;
