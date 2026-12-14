// Dashboard figures, CSV exports, database backups and restore.
import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { q, db, BACKUP_DIR, DATA_DIR, RESTORE_PENDING } from '../db.js';
import { requireRole } from '../auth.js';
import { badRequest, notFound, dateParam } from '../http.js';
import { getSettings } from '../settings.js';
import { currentShift, shiftSummary, kitchenQueue } from '../orders.js';
import { audit } from '../audit.js';

export const system = Router();

// ---- Dashboard ------------------------------------------------------------------

system.get('/dashboard', requireRole('manager'), (_req, res) => {
  const { today, yesterday } = q.get("SELECT date('now','localtime') AS today, date('now','localtime','-1 day') AS yesterday");
  const day = (d) => q.get(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents),0) AS total_cents, COALESCE(SUM(guests),0) AS guests
     FROM orders WHERE status = 'paid' AND closed_at >= ? AND closed_at < date(?, '+1 day')`,
    d, d,
  );
  // Same time yesterday, for a fair "so far today" comparison.
  const yesterdaySoFar = q.get(
    `SELECT COALESCE(SUM(total_cents),0) AS total_cents FROM orders
     WHERE status = 'paid' AND closed_at >= ? AND closed_at <= datetime('now','localtime','-1 day')`,
    yesterday,
  ).total_cents;
  const hourly = (d) => q.all(
    `SELECT CAST(strftime('%H', closed_at) AS INTEGER) AS hour, SUM(total_cents) AS total_cents, COUNT(*) AS orders
     FROM orders WHERE status = 'paid' AND closed_at >= ? AND closed_at < date(?, '+1 day') GROUP BY hour`,
    d, d,
  );
  const daily = q.all(
    `SELECT date(closed_at) AS day, SUM(total_cents) AS total_cents, COUNT(*) AS orders
     FROM orders WHERE status = 'paid' AND closed_at >= date('now','localtime','-29 days') GROUP BY day ORDER BY day`,
  );
  const topItems = q.all(
    `SELECT oi.name, SUM(oi.qty) AS qty, SUM(oi.qty * oi.price_cents) AS amount_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.status = 'paid' AND oi.status != 'void' AND o.closed_at >= date('now','localtime','-6 days')
     GROUP BY oi.menu_item_id, oi.name ORDER BY qty DESC LIMIT 6`,
  );
  const payments = q.all(
    `SELECT p.method, SUM(p.amount_cents) AS amount_cents, COUNT(*) AS count
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE o.status = 'paid' AND o.closed_at >= ? GROUP BY p.method`,
    today,
  );
  const lowStock = q.all(
    `SELECT id, name, unit, qty, reorder_level FROM stock_items
     WHERE active = 1 AND qty <= reorder_level ORDER BY (qty / (reorder_level + 0.0001)) LIMIT 8`,
  );
  const open = q.get("SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents),0) AS total_cents FROM orders WHERE status = 'open'");
  const credit = q.get(
    `SELECT COALESCE(SUM(b),0) AS amount_cents, COUNT(*) AS customers FROM (
       SELECT SUM(amount_cents) AS b FROM account_transactions GROUP BY customer_id HAVING b > 0)`,
  );
  const monthStart = today.slice(0, 8) + '01';
  const month = q.get(
    `SELECT COALESCE(SUM(total_cents - tax_cents),0) AS net_cents FROM orders
     WHERE status = 'paid' AND closed_at >= ?`,
    monthStart,
  );
  const monthExpenses = q.get('SELECT COALESCE(SUM(amount_cents),0) AS c FROM expenses WHERE expense_date >= ?', monthStart).c;
  const monthCogs = q.get(
    `SELECT COALESCE(-SUM(change * COALESCE(cost_cents,0)),0) AS c FROM stock_movements
     WHERE reason IN ('sale','void_return') AND created_at >= ?`,
    monthStart,
  ).c;

  res.json({
    today,
    todayStats: day(today),
    yesterdayStats: day(yesterday),
    yesterdaySoFar,
    hourlyToday: hourly(today),
    hourlyYesterday: hourly(yesterday),
    daily,
    topItems,
    payments,
    lowStock,
    open,
    credit,
    kitchenTickets: kitchenQueue().length,
    shift: shiftSummary(currentShift()),
    month: { net_sales_cents: month.net_cents, cogs_cents: Math.round(monthCogs), expenses_cents: monthExpenses },
  });
});

// ---- CSV exports ----------------------------------------------------------------

const money = (c) => (c == null ? '' : (c / 100).toFixed(2));
function csv(rows, columns) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map((c) => esc(c[0])).join(',');
  const body = rows.map((r) => columns.map((c) => esc(c[1](r))).join(',')).join('\r\n');
  return '﻿' + head + '\r\n' + body + '\r\n'; // BOM so Excel reads UTF-8
}

const EXPORTS = {
  orders: {
    label: 'Orders',
    query: (from, to) => q.all(
      `SELECT o.*, t.name AS table_name, u.name AS user_name, c.name AS customer_name,
         (SELECT GROUP_CONCAT(DISTINCT method) FROM payments WHERE order_id = o.id) AS methods
       FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id LEFT JOIN users u ON u.id = o.user_id
       LEFT JOIN customers c ON c.id = o.customer_id
       WHERE o.created_at >= ? AND o.created_at < date(?, '+1 day') ORDER BY o.id`, from, to),
    columns: [
      ['Order', (r) => r.id], ['Opened', (r) => r.created_at], ['Closed', (r) => r.closed_at], ['Status', (r) => r.status],
      ['Type', (r) => (r.type === 'dine_in' ? 'Dine-in' : 'Takeaway')], ['Table', (r) => r.table_name], ['Name', (r) => r.label],
      ['Staff', (r) => r.user_name], ['Customer', (r) => r.customer_name], ['Guests', (r) => r.guests],
      ['Subtotal', (r) => money(r.subtotal_cents)], ['Deal savings', (r) => money(r.promo_cents)], ['Discount', (r) => money(r.discount_cents)],
      ['Service charge', (r) => money(r.service_cents)], ['Tax', (r) => money(r.tax_cents)],
      ['Total', (r) => money(r.total_cents)], ['Paid by', (r) => r.methods], ['Void reason', (r) => r.void_reason],
    ],
  },
  items: {
    label: 'Items sold',
    query: (from, to) => q.all(
      `SELECT oi.*, o.closed_at, c.name AS category FROM order_items oi JOIN orders o ON o.id = oi.order_id
       LEFT JOIN menu_items m ON m.id = oi.menu_item_id LEFT JOIN categories c ON c.id = m.category_id
       WHERE o.status = 'paid' AND oi.status != 'void' AND o.closed_at >= ? AND o.closed_at < date(?, '+1 day') ORDER BY o.id, oi.id`, from, to),
    columns: [
      ['Order', (r) => r.order_id], ['Closed', (r) => r.closed_at], ['Category', (r) => r.category], ['Item', (r) => r.name],
      ['Options', (r) => (r.modifiers ? JSON.parse(r.modifiers).map((m) => m.name).join('; ') : '')], ['Note', (r) => r.note],
      ['Qty', (r) => r.qty], ['Unit price', (r) => money(r.price_cents)], ['Line total', (r) => money(r.qty * r.price_cents)],
      ['Deal', (r) => r.promo_name], ['Menu price', (r) => money(r.base_price_cents)],
    ],
  },
  payments: {
    label: 'Payments',
    query: (from, to) => q.all(
      `SELECT p.*, u.name AS user_name, c.name AS customer_name, o.status AS order_status FROM payments p
       JOIN orders o ON o.id = p.order_id LEFT JOIN users u ON u.id = p.user_id LEFT JOIN customers c ON c.id = p.customer_id
       WHERE p.created_at >= ? AND p.created_at < date(?, '+1 day') ORDER BY p.id`, from, to),
    columns: [
      ['Payment', (r) => r.id], ['Order', (r) => r.order_id], ['Time', (r) => r.created_at], ['Method', (r) => r.method],
      ['Amount', (r) => money(r.amount_cents)], ['Tip', (r) => money(r.tip_cents)], ['Tendered', (r) => money(r.tendered_cents)], ['Change', (r) => money(r.change_cents)],
      ['Reference', (r) => r.reference], ['Customer', (r) => r.customer_name], ['Staff', (r) => r.user_name], ['Shift', (r) => r.shift_id],
      ['Order status', (r) => r.order_status],
    ],
  },
  expenses: {
    label: 'Expenses',
    query: (from, to) => q.all(
      `SELECT e.*, u.name AS user_name, s.name AS supplier_name FROM expenses e LEFT JOIN users u ON u.id = e.user_id
       LEFT JOIN suppliers s ON s.id = e.supplier_id WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date, e.id`, from, to),
    columns: [
      ['Date', (r) => r.expense_date], ['Category', (r) => r.category], ['Description', (r) => r.description],
      ['Amount', (r) => money(r.amount_cents)], ['Paid by', (r) => r.method], ['From till', (r) => (r.shift_id ? 'Yes' : '')],
      ['Supplier', (r) => r.supplier_name], ['Recorded by', (r) => r.user_name],
    ],
  },
  purchases: {
    label: 'Purchases',
    query: (from, to) => q.all(
      `SELECT p.*, s.name AS supplier_name FROM purchase_orders p LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.created_at >= ? AND p.created_at < date(?, '+1 day') ORDER BY p.id`, from, to),
    columns: [
      ['Purchase', (r) => r.id], ['Created', (r) => r.created_at], ['Supplier', (r) => r.supplier_name], ['Status', (r) => r.status],
      ['Reference', (r) => r.reference], ['Total', (r) => money(r.total_cents)], ['Paid', (r) => (r.paid ? 'Yes' : 'No')],
      ['Received', (r) => r.received_at],
    ],
  },
  stock: {
    label: 'Stock levels',
    query: () => q.all('SELECT * FROM stock_items WHERE active = 1 ORDER BY name'),
    columns: [
      ['Item', (r) => r.name], ['Unit', (r) => r.unit], ['In stock', (r) => r.qty], ['Reorder at', (r) => r.reorder_level],
      ['Unit cost', (r) => money(r.cost_cents)], ['Value', (r) => money(Math.round(Math.max(0, r.qty) * r.cost_cents))],
    ],
  },
  customers: {
    label: 'Customers',
    query: () => q.all(
      `SELECT c.*, (SELECT COALESCE(SUM(amount_cents),0) FROM account_transactions WHERE customer_id = c.id) AS balance_cents
       FROM customers c ORDER BY c.name`),
    columns: [
      ['Name', (r) => r.name], ['Phone', (r) => r.phone], ['Credit limit', (r) => money(r.credit_limit_cents)],
      ['Owes', (r) => money(r.balance_cents)], ['Active', (r) => (r.active ? 'Yes' : 'No')],
    ],
  },
};

system.get('/export/:kind', requireRole('manager'), (req, res) => {
  const kind = req.params.kind.replace(/\.csv$/, '');
  const ex = EXPORTS[kind];
  if (!ex) throw notFound('Unknown export');
  const today = q.get("SELECT date('now','localtime') AS d").d;
  const from = dateParam(req.query.from) ?? today;
  const to = dateParam(req.query.to) ?? from;
  const name = ['stock', 'customers'].includes(kind)
    ? `${kind}_${today}.csv`
    : `${kind}_${from}${to !== from ? `_to_${to}` : ''}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(csv(ex.query(from, to), ex.columns));
});

// ---- Backups --------------------------------------------------------------------

const AUTO_RE = /^pos-\d{4}-\d{2}-\d{2}\.db$/;
const SAFE_RE = /^[\w.-]+\.db$/;
const localStamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` };
};

export function backupTo(file) {
  fs.rmSync(file, { force: true });
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

/** Daily automatic backup, keeping the newest N. Safe to call often. */
export function autoBackup() {
  const s = getSettings();
  if (s.auto_backup !== '1') return null;
  const file = path.join(BACKUP_DIR, `pos-${localStamp().date}.db`);
  if (!fs.existsSync(file)) backupTo(file);
  const keep = Math.max(1, Number(s.backup_keep_days) || 14);
  const autos = fs.readdirSync(BACKUP_DIR).filter((f) => AUTO_RE.test(f)).sort().reverse();
  for (const old of autos.slice(keep)) fs.rmSync(path.join(BACKUP_DIR, old), { force: true });
  return file;
}

function listBackups() {
  return fs.readdirSync(BACKUP_DIR)
    .filter((f) => SAFE_RE.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUP_DIR, f));
      return { name: f, size: st.size, modified: st.mtime.toISOString(), kind: AUTO_RE.test(f) ? 'auto' : f.startsWith('pre-restore') ? 'pre-restore' : 'manual' };
    })
    .sort((a, b) => b.modified.localeCompare(a.modified));
}

system.get('/backups', requireRole('admin'), (_req, res) => {
  res.json({ files: listBackups(), folder: BACKUP_DIR, restore_pending: fs.existsSync(RESTORE_PENDING) });
});

system.post('/backups', requireRole('admin'), (_req, res) => {
  const { date, time } = localStamp();
  backupTo(path.join(BACKUP_DIR, `manual-${date}-${time}.db`));
  res.json({ files: listBackups() });
});

system.get('/backups/download', requireRole('admin'), (_req, res) => {
  const { date, time } = localStamp();
  const file = backupTo(path.join(BACKUP_DIR, `manual-${date}-${time}.db`));
  res.download(file, `pos-backup-${date}-${time}.db`);
});

system.get('/backups/file/:name', requireRole('admin'), (req, res) => {
  const name = req.params.name;
  if (!SAFE_RE.test(name)) throw badRequest('Bad file name');
  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) throw notFound('Backup not found');
  res.download(file, name);
});

/** Upload a .db file; it replaces the database the next time the server starts. */
system.post(
  '/backups/restore',
  requireRole('admin'),
  express.raw({ type: () => true, limit: '1gb' }),
  (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 100 || buf.subarray(0, 16).toString('latin1') !== 'SQLite format 3\u0000') {
      throw badRequest('That file is not a POS backup (.db)');
    }
    const tmp = path.join(DATA_DIR, 'restore-upload.tmp');
    fs.writeFileSync(tmp, buf);
    try {
      const check = new DatabaseSync(tmp, { readOnly: true });
      const tables = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
      const ok = check.prepare('PRAGMA quick_check').get();
      check.close();
      if (!['users', 'orders', 'order_items', 'menu_items'].every((t) => tables.has(t))) throw badRequest('That database is not from this POS');
      if (Object.values(ok)[0] !== 'ok') throw badRequest('That backup file is damaged');
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      if (err.status) throw err;
      throw badRequest('That file could not be read as a POS backup');
    }
    fs.renameSync(tmp, RESTORE_PENDING);
    audit(req, 'system.backup_restore', `Uploaded a backup to restore (${(buf.length / 1048576).toFixed(1)} MB) — takes effect on restart`);
    res.json({ ok: true, restart_required: true });
  },
);

system.post('/backups/restore/cancel', requireRole('admin'), (_req, res) => {
  fs.rmSync(RESTORE_PENDING, { force: true });
  res.json({ ok: true });
});

/** Exit with code 75; start-pos.bat restarts the server when it sees it. */
system.post('/system/restart', requireRole('admin'), (_req, res) => {
  res.json({ ok: true });
  setTimeout(() => process.exit(75), 300);
});
