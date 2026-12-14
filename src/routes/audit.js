// Audit log viewer (manager). Read-only: entries can never be edited or deleted.
import { Router } from 'express';
import { q } from '../db.js';
import { badRequest, dateParam, optInt } from '../http.js';
import { ACTIONS } from '../audit.js';

const r = Router();

// Filter groups shown as chips on the audit screen.
const GROUPS = {
  order: ['order'],
  cash: ['shift', 'customer.repayment', 'expense'],
  menu: ['menu', 'promo'],
  stock: ['stock'],
  access: ['auth', 'override'],
  admin: ['user', 'settings', 'system', 'customer.credit_limit', 'customer.adjustment'],
};

const SELECT = `
  SELECT a.*, u.name AS user_name, ap.name AS approved_by_name
  FROM audit_log a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users ap ON ap.id = a.approved_by`;

r.get('/', (req, res) => {
  const today = q.get("SELECT date('now','localtime') AS d").d;
  const from = dateParam(req.query.from) ?? today;
  const to = dateParam(req.query.to) ?? from;
  if (to < from) throw badRequest('"To" date is before "from" date');
  const where = ["a.created_at >= ? AND a.created_at < date(?, '+1 day')"];
  const params = [from, to];
  const userId = optInt(req.query.user_id, 'Staff', { min: 1 });
  if (userId) {
    where.push('(a.user_id = ? OR a.approved_by = ?)');
    params.push(userId, userId);
  }
  if (['info', 'notice', 'warning'].includes(req.query.severity)) {
    // "notice" means notice and above.
    where.push(req.query.severity === 'warning' ? "a.severity = 'warning'" : req.query.severity === 'notice' ? "a.severity IN ('notice','warning')" : '1');
  }
  const group = GROUPS[String(req.query.group || '')];
  if (group) {
    where.push(`(${group.map(() => '(a.action = ? OR a.action LIKE ?)').join(' OR ')})`);
    for (const g of group) params.push(g, `${g}.%`);
  }
  if (req.query.approved === '1') where.push('a.approved_by IS NOT NULL');
  const search = String(req.query.q || '').trim();
  if (search) {
    if (/^#?\d+$/.test(search)) {
      where.push('a.order_id = ?');
      params.push(Number(search.replace('#', '')));
    } else {
      where.push('a.summary LIKE ?');
      params.push(`%${search}%`);
    }
  }
  const W = where.join(' AND ');
  const rows = q.all(`${SELECT} WHERE ${W} ORDER BY a.id DESC LIMIT 1000`, ...params);
  for (const row of rows) {
    row.label = ACTIONS[row.action]?.label || row.action;
    try {
      row.details = row.details ? JSON.parse(row.details) : null;
    } catch {}
  }

  // Headline numbers for the same period (ignores the other filters).
  const range = [from, to];
  const RANGE = "created_at >= ? AND created_at < date(?, '+1 day')";
  const count = (actions) =>
    q.get(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS amount_cents FROM audit_log
       WHERE ${RANGE} AND action IN (${actions.map(() => '?').join(',')})`,
      ...range, ...actions,
    );
  const summary = {
    voids: count(['order.item_voided', 'order.voided']),
    refunds: count(['order.refunded']),
    discounts: count(['order.discount', 'order.service_waived']),
    removed_payments: count(['order.payment_removed']),
    cash_out: count(['shift.cash_out']),
    price_changes: count(['menu.price_changed']),
    failed_pins: count(['auth.login_failed', 'override.failed']),
    overrides: q.get(`SELECT COUNT(*) AS n FROM audit_log WHERE ${RANGE} AND approved_by IS NOT NULL`, ...range).n,
    warnings: q.get(`SELECT COUNT(*) AS n FROM audit_log WHERE ${RANGE} AND severity = 'warning'`, ...range).n,
  };
  // Who triggered the most warnings — a pattern is more telling than one entry.
  const byStaff = q.all(
    `SELECT u.id, u.name, COUNT(*) AS n,
            SUM(CASE WHEN a.severity = 'warning' THEN 1 ELSE 0 END) AS warnings,
            COALESCE(SUM(CASE WHEN a.action IN ('order.item_voided','order.voided','order.refunded','order.payment_removed') THEN a.amount_cents END), 0) AS voided_cents
     FROM audit_log a JOIN users u ON u.id = a.user_id
     WHERE a.created_at >= ? AND a.created_at < date(?, '+1 day') AND a.severity != 'info'
     GROUP BY u.id ORDER BY warnings DESC, n DESC LIMIT 12`,
    ...range,
  );
  const staff = q.all('SELECT id, name, role, active FROM users ORDER BY active DESC, name');
  res.json({ from, to, rows, summary, byStaff, staff, truncated: rows.length === 1000 });
});

r.get('/order/:id', (req, res) => {
  const id = Number(req.params.id);
  const rows = q.all(`${SELECT} WHERE a.order_id = ? ORDER BY a.id`, id);
  for (const row of rows) row.label = ACTIONS[row.action]?.label || row.action;
  res.json(rows);
});

r.get('/actions', (_req, res) => res.json(ACTIONS));

export default r;
