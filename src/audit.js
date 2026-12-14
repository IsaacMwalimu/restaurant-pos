// Audit trail: an append-only record of sensitive actions (voids, discounts,
// refunds, price changes, drawer movements, logins...). Nothing deletes from it.
import { q } from './db.js';

/**
 * Severity:
 *  info    — routine but worth keeping (login, menu edit, stock count)
 *  notice  — money-affecting decisions (discount, cash out, price change)
 *  warning — the things theft hides behind (voids after sending, refunds, removed payments, drawer shortages)
 */
export const ACTIONS = {
  'auth.login': { label: 'Logged in', severity: 'info' },
  'auth.login_failed': { label: 'Wrong PIN', severity: 'notice' },
  'auth.logout': { label: 'Logged out', severity: 'info' },
  'auth.pin_changed': { label: 'Changed own PIN', severity: 'info' },
  'override.failed': { label: 'Wrong manager PIN', severity: 'warning' },

  'order.item_removed': { label: 'Removed unsent item', severity: 'info' },
  'order.item_voided': { label: 'Voided item', severity: 'warning' },
  'order.discount': { label: 'Discount', severity: 'notice' },
  'order.discount_removed': { label: 'Discount removed', severity: 'info' },
  'order.service_waived': { label: 'Service charge removed', severity: 'notice' },
  'order.service_restored': { label: 'Service charge added back', severity: 'info' },
  'order.payment_removed': { label: 'Payment removed', severity: 'warning' },
  'order.voided': { label: 'Order voided', severity: 'warning' },
  'order.refunded': { label: 'Paid order refunded', severity: 'warning' },
  'order.discarded': { label: 'Empty bill discarded', severity: 'info' },
  'order.moved': { label: 'Items moved', severity: 'info' },
  'order.merged': { label: 'Bills merged', severity: 'info' },
  'order.bill_printed': { label: 'Bill printed', severity: 'info' },
  'order.receipt_reprinted': { label: 'Receipt reprinted', severity: 'notice' },

  'shift.opened': { label: 'Shift opened', severity: 'info' },
  'shift.closed': { label: 'Shift closed', severity: 'notice' },
  'shift.cash_in': { label: 'Cash in', severity: 'notice' },
  'shift.cash_out': { label: 'Cash out', severity: 'notice' },

  'menu.price_changed': { label: 'Price changed', severity: 'notice' },
  'menu.item_created': { label: 'Menu item added', severity: 'info' },
  'menu.item_updated': { label: 'Menu item edited', severity: 'info' },
  'menu.options_changed': { label: 'Option group edited', severity: 'info' },
  'promo.saved': { label: 'Deal saved', severity: 'notice' },
  'promo.deleted': { label: 'Deal deleted', severity: 'notice' },

  'stock.adjusted': { label: 'Stock adjusted', severity: 'info' },
  'stock.waste': { label: 'Stock written off', severity: 'notice' },
  'stock.count': { label: 'Stock counted', severity: 'info' },

  'customer.credit_limit': { label: 'Credit limit changed', severity: 'notice' },
  'customer.adjustment': { label: 'Account adjusted', severity: 'warning' },
  'customer.repayment': { label: 'Credit repayment', severity: 'info' },

  'expense.created': { label: 'Expense recorded', severity: 'info' },
  'expense.deleted': { label: 'Expense deleted', severity: 'notice' },

  'user.created': { label: 'Staff added', severity: 'notice' },
  'user.updated': { label: 'Staff changed', severity: 'notice' },
  'settings.changed': { label: 'Settings changed', severity: 'notice' },
  'system.backup_restore': { label: 'Backup restore started', severity: 'warning' },
};

const deviceOf = (req) => {
  if (!req) return null;
  const ip = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '::1' || ip === '127.0.0.1' ? 'this computer' : ip || null;
};

/**
 * audit(req, action, summary, { order_id, amount_cents, details, approved_by, severity, user_id })
 * `req` may be null for system actions. `approved_by` is a user object or id.
 */
export function audit(req, action, summary, extra = {}) {
  const def = ACTIONS[action] || { severity: 'info' };
  const approver = extra.approved_by && typeof extra.approved_by === 'object' ? extra.approved_by.id : extra.approved_by;
  const userId = extra.user_id ?? req?.user?.id ?? null;
  q.run(
    `INSERT INTO audit_log (user_id, approved_by, action, severity, summary, order_id, amount_cents, details, device)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId,
    approver && approver !== userId ? approver : null,
    action,
    extra.severity || def.severity,
    String(summary).slice(0, 300),
    extra.order_id ?? null,
    extra.amount_cents ?? null,
    extra.details == null ? null : typeof extra.details === 'string' ? extra.details : JSON.stringify(extra.details),
    deviceOf(req),
  );
}

/** Attaches an audit entry to an error; the error handler writes it after any rollback. */
export function auditOnError(err, action, summary, extra = {}) {
  err.audit = { action, summary, extra };
  return err;
}
