// Cash drawer shifts: open with a float, record cash in/out, close with a count.
import { Router } from 'express';
import { q, tx, NOW } from '../db.js';
import { authorize } from '../auth.js';
import { badRequest, notFound, reqInt, reqStr, optStr, idParam } from '../http.js';
import { currentShift, shiftSummary } from '../orders.js';
import { audit } from '../audit.js';

const fmt = (c) => (c / 100).toFixed(2);

const r = Router();

r.get('/current', (_req, res) => res.json(shiftSummary(currentShift())));

r.get('/', (_req, res) => {
  const rows = q.all(
    `SELECT s.*, a.name AS opened_by_name, b.name AS closed_by_name,
       (SELECT COALESCE(SUM(amount_cents), 0) FROM payments WHERE shift_id = s.id) AS sales_cents
     FROM shifts s LEFT JOIN users a ON a.id = s.opened_by LEFT JOIN users b ON b.id = s.closed_by
     ORDER BY s.id DESC LIMIT 100`,
  );
  for (const s of rows) s.variance_cents = s.counted_cents == null ? null : s.counted_cents - s.expected_cents;
  res.json(rows);
});

r.get('/:id', (req, res) => {
  const s = q.get('SELECT * FROM shifts WHERE id = ?', idParam(req.params.id));
  if (!s) throw notFound('Shift not found');
  res.json(shiftSummary(s));
});

r.post('/open', (req, res) => {
  const float = reqInt(req.body.opening_float_cents ?? 0, 'Opening float', { min: 0 });
  const result = tx(() => {
    if (currentShift()) throw badRequest('A shift is already open');
    const row = q.run('INSERT INTO shifts (opened_by, opening_float_cents, note) VALUES (?, ?, ?)', req.user.id, float, optStr(req.body.note, 'Note', { max: 200 }));
    audit(req, 'shift.opened', `Opened shift #${row.id} with a float of ${fmt(float)}`, { amount_cents: float, details: { shift_id: row.id } });
    return shiftSummary(q.get('SELECT * FROM shifts WHERE id = ?', row.id));
  });
  res.status(201).json(result);
});

r.post('/cash', (req, res) => {
  const type = req.body.type;
  if (!['in', 'out'].includes(type)) throw badRequest('Choose cash in or cash out');
  const amount = reqInt(req.body.amount_cents, 'Amount', { min: 1 });
  const reason = reqStr(req.body.reason, 'Reason', { max: 200 });
  const result = tx(() => {
    const shift = currentShift();
    if (!shift) throw badRequest('Open a shift first', 'NO_SHIFT');
    const approver = type === 'out' ? authorize(req, 'manager', 'Taking cash out of the drawer') : req.user;
    if (type === 'out') {
      const expected = shiftSummary(shift).cash.expected_cents;
      if (amount > expected) throw badRequest('That is more cash than the drawer should hold');
    }
    q.run(
      'INSERT INTO cash_movements (shift_id, type, amount_cents, reason, user_id, approved_by) VALUES (?, ?, ?, ?, ?, ?)',
      shift.id, type, amount, reason, req.user.id, approver.id,
    );
    audit(req, type === 'in' ? 'shift.cash_in' : 'shift.cash_out', `${type === 'in' ? 'Put' : 'Took'} ${fmt(amount)} ${type === 'in' ? 'into' : 'out of'} the drawer — ${reason}`, {
      amount_cents: amount, approved_by: approver, details: { shift_id: shift.id, reason },
    });
    return shiftSummary(shift);
  });
  res.json(result);
});

r.post('/close', (req, res) => {
  const counted = reqInt(req.body.counted_cents, 'Counted cash', { min: 0 });
  const note = optStr(req.body.note, 'Note', { max: 300 });
  const result = tx(() => {
    const shift = currentShift();
    if (!shift) throw badRequest('There is no open shift');
    const approver = authorize(req, 'manager', 'Closing the shift');
    const expected = shiftSummary(shift).cash.expected_cents;
    q.run(
      `UPDATE shifts SET status = 'closed', closed_at = ${NOW}, closed_by = ?, expected_cents = ?, counted_cents = ?,
         note = TRIM(COALESCE(note, '') || ' ' || COALESCE(?, '')) WHERE id = ?`,
      approver.id, expected, counted, note, shift.id,
    );
    const diff = counted - expected;
    audit(req, 'shift.closed', `Closed shift #${shift.id}: expected ${fmt(expected)}, counted ${fmt(counted)}${diff ? ` — ${diff < 0 ? 'SHORT' : 'over'} by ${fmt(Math.abs(diff))}` : ', exact'}`, {
      amount_cents: diff, approved_by: approver, severity: diff < 0 ? 'warning' : 'notice', details: { shift_id: shift.id, expected, counted, note },
    });
    return shiftSummary(q.get('SELECT * FROM shifts WHERE id = ?', shift.id));
  });
  res.json(result);
});

export default r;
