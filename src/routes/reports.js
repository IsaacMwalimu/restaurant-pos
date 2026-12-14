// Sales reports for a date range (manager).
import { Router } from 'express';
import { q } from '../db.js';
import { badRequest, dateParam } from '../http.js';

const r = Router();

r.get('/summary', (req, res) => {
  const today = q.get("SELECT date('now','localtime') AS d").d;
  const from = dateParam(req.query.from) ?? today;
  const to = dateParam(req.query.to) ?? from;
  if (to < from) throw badRequest('"To" date is before "from" date');

  // Paid orders, by the time they were closed.
  const PAID = "o.status = 'paid' AND o.closed_at >= ? AND o.closed_at < date(?, '+1 day')";
  const range = [from, to];

  const totals = q.get(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal_cents),0) AS gross_cents,
            COALESCE(SUM(promo_cents),0) AS promo_cents, COALESCE(SUM(service_cents),0) AS service_cents,
            COALESCE(SUM(discount_cents),0) AS discount_cents, COALESCE(SUM(tax_cents),0) AS tax_cents,
            COALESCE(SUM(total_cents),0) AS total_cents, COALESCE(SUM(guests),0) AS guests
     FROM orders o WHERE ${PAID}`,
    ...range,
  );

  const byMethod = q.all(
    `SELECT p.method, COUNT(*) AS count, SUM(p.amount_cents) AS amount_cents, SUM(p.tip_cents) AS tip_cents
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE ${PAID} GROUP BY p.method ORDER BY amount_cents DESC`,
    ...range,
  );

  const byType = q.all(
    `SELECT o.type, COUNT(*) AS orders, SUM(o.total_cents) AS total_cents
     FROM orders o WHERE ${PAID} GROUP BY o.type`,
    ...range,
  );

  const byStaff = q.all(
    `SELECT u.name, COUNT(*) AS orders, SUM(o.total_cents) AS total_cents, SUM(o.service_cents) AS service_cents,
            (SELECT COALESCE(SUM(p.tip_cents), 0) FROM payments p JOIN orders o2 ON o2.id = p.order_id
              WHERE o2.user_id = o.user_id AND o2.status = 'paid' AND o2.closed_at >= ? AND o2.closed_at < date(?, '+1 day')) AS tip_cents
     FROM orders o JOIN users u ON u.id = o.user_id
     WHERE ${PAID} GROUP BY o.user_id ORDER BY total_cents DESC`,
    ...range,
    ...range,
  );

  // Happy-hour and multi-buy deals used.
  const deals = q.all(
    `SELECT oi.promo_name AS name, SUM(oi.qty) AS qty, SUM(oi.qty * oi.price_cents) AS amount_cents,
            SUM(oi.qty * (COALESCE(oi.base_price_cents, oi.price_cents) - oi.price_cents)) AS saved_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE ${PAID} AND oi.status != 'void' AND oi.promo_id IS NOT NULL
     GROUP BY oi.promo_id ORDER BY amount_cents DESC`,
    ...range,
  );

  const topItems = q.all(
    `SELECT oi.name, SUM(oi.qty) AS qty, SUM(oi.qty * oi.price_cents) AS amount_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE ${PAID} AND oi.status != 'void'
     GROUP BY oi.menu_item_id, oi.name ORDER BY qty DESC, amount_cents DESC LIMIT 25`,
    ...range,
  );

  const byCategory = q.all(
    `SELECT COALESCE(c.name, 'Uncategorised') AS name, SUM(oi.qty) AS qty, SUM(oi.qty * oi.price_cents) AS amount_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     LEFT JOIN menu_items m ON m.id = oi.menu_item_id LEFT JOIN categories c ON c.id = m.category_id
     WHERE ${PAID} AND oi.status != 'void'
     GROUP BY c.id ORDER BY amount_cents DESC`,
    ...range,
  );

  const byHour = q.all(
    `SELECT CAST(strftime('%H', o.closed_at) AS INTEGER) AS hour, COUNT(*) AS orders, SUM(o.total_cents) AS total_cents
     FROM orders o WHERE ${PAID} GROUP BY hour ORDER BY hour`,
    ...range,
  );

  const voidedOrders = q.all(
    `SELECT o.id, o.total_cents, o.void_reason, o.voided_at, u.name AS voided_by,
            CASE WHEN o.closed_at IS NOT NULL THEN 1 ELSE 0 END AS was_paid
     FROM orders o LEFT JOIN users u ON u.id = o.voided_by
     WHERE o.status = 'void' AND o.voided_at >= ? AND o.voided_at < date(?, '+1 day')
     ORDER BY o.id`,
    ...range,
  );

  const voidedItems = q.get(
    `SELECT COUNT(*) AS lines, COALESCE(SUM(oi.qty * oi.price_cents),0) AS amount_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE oi.status = 'void' AND o.status != 'void' AND o.created_at >= ? AND o.created_at < date(?, '+1 day')`,
    ...range,
  );

  const repayments = q.all(
    `SELECT method, COUNT(*) AS count, -SUM(amount_cents) AS amount_cents
     FROM account_transactions
     WHERE kind = 'repayment' AND created_at >= ? AND created_at < date(?, '+1 day')
     GROUP BY method`,
    ...range,
  );

  const outstanding = q.get(
    `SELECT COUNT(*) AS customers, COALESCE(SUM(b), 0) AS amount_cents FROM (
       SELECT SUM(amount_cents) AS b FROM account_transactions GROUP BY customer_id HAVING b > 0)`,
  );

  const open = q.get(
    "SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents),0) AS total_cents FROM orders WHERE status = 'open'",
  );

  // Cash the drawer should hold from this period's takings (excludes any opening float).
  // Cash physically taken in the period, whatever later happened to the bill;
  // refunds of paid bills are then taken off. (Counting only bills still paid
  // would subtract a refund for a sale that was never added.)
  const cashTaken = q.get(
    `SELECT COALESCE(SUM(amount_cents),0) AS amount, COALESCE(SUM(tip_cents),0) AS tips FROM payments
     WHERE method = 'cash' AND created_at >= ? AND created_at < date(?, '+1 day')`,
    ...range,
  );
  const cashSales = cashTaken.amount;
  const cashTips = cashTaken.tips;
  const tips = byMethod.reduce((s, m) => s + (m.tip_cents || 0), 0);
  const cashRepay = repayments.find((m) => m.method === 'cash')?.amount_cents ?? 0;
  const cashRefunds = q.get(
    `SELECT COALESCE(SUM(p.amount_cents + p.tip_cents),0) AS a FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.method = 'cash' AND o.status = 'void' AND o.closed_at IS NOT NULL
       AND o.voided_at >= ? AND o.voided_at < date(?, '+1 day')`,
    ...range,
  ).a;

  res.json({
    from,
    to,
    totals,
    byMethod,
    byType,
    byStaff,
    deals,
    tips_cents: tips,
    topItems,
    byCategory,
    byHour,
    voidedOrders,
    voidedItems,
    repayments,
    outstanding,
    open,
    cash: { sales_cents: cashSales, tips_cents: cashTips, repayments_cents: cashRepay, refunds_cents: cashRefunds, expected_cents: cashSales + cashTips + cashRepay - cashRefunds },
  });
});

/**
 * Profit for a period: sales (excl. tax) − cost of ingredients sold − waste − expenses.
 * Ingredient cost uses each stock item's unit cost at the moment it was used.
 */
r.get('/profit', (req, res) => {
  const today = q.get("SELECT date('now','localtime') AS d").d;
  const from = dateParam(req.query.from) ?? today;
  const to = dateParam(req.query.to) ?? from;
  if (to < from) throw badRequest('"To" date is before "from" date');
  const range = [from, to];
  const RANGE = "created_at >= ? AND created_at < date(?, '+1 day')";

  const sales = q.get(
    `SELECT COALESCE(SUM(total_cents - tax_cents),0) AS net_cents, COALESCE(SUM(tax_cents),0) AS tax_cents, COUNT(*) AS orders
     FROM orders WHERE status = 'paid' AND closed_at >= ? AND closed_at < date(?, '+1 day')`,
    ...range,
  );
  const cogs = q.get(
    `SELECT COALESCE(-SUM(change * COALESCE(cost_cents,0)),0) AS c FROM stock_movements
     WHERE reason IN ('sale','void_return') AND ${RANGE}`,
    ...range,
  ).c;
  const waste = q.get(
    `SELECT COALESCE(-SUM(change * COALESCE(cost_cents,0)),0) AS c FROM stock_movements
     WHERE reason = 'waste' AND ${RANGE}`,
    ...range,
  ).c;
  const expenses = q.all(
    `SELECT category, COUNT(*) AS count, SUM(amount_cents) AS amount_cents FROM expenses
     WHERE expense_date BETWEEN ? AND ? GROUP BY category ORDER BY amount_cents DESC`,
    ...range,
  );
  const purchases = q.get(
    `SELECT COUNT(*) AS count, COALESCE(SUM(total_cents),0) AS amount_cents FROM purchase_orders
     WHERE status = 'received' AND received_at >= ? AND received_at < date(?, '+1 day')`,
    ...range,
  );
  // Revenue from dishes with no recipe has no ingredient cost — flag it so profit isn't overstated silently.
  const noRecipe = q.all(
    `SELECT oi.name, SUM(oi.qty) AS qty, SUM(oi.qty * oi.price_cents) AS amount_cents
     FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.status = 'paid' AND oi.status != 'void' AND o.closed_at >= ? AND o.closed_at < date(?, '+1 day')
       AND NOT EXISTS (SELECT 1 FROM recipes r WHERE r.menu_item_id = oi.menu_item_id)
     GROUP BY oi.menu_item_id, oi.name ORDER BY amount_cents DESC`,
    ...range,
  );
  const byDay = q.all(
    `WITH s AS (SELECT date(closed_at) AS d, SUM(total_cents - tax_cents) AS net FROM orders
                WHERE status = 'paid' AND closed_at >= ? AND closed_at < date(?, '+1 day') GROUP BY d),
          c AS (SELECT date(created_at) AS d, -SUM(change * COALESCE(cost_cents,0)) AS cost FROM stock_movements
                WHERE reason IN ('sale','void_return','waste') AND ${RANGE} GROUP BY d),
          e AS (SELECT expense_date AS d, SUM(amount_cents) AS exp FROM expenses WHERE expense_date BETWEEN ? AND ? GROUP BY d),
          days AS (SELECT d FROM s UNION SELECT d FROM c UNION SELECT d FROM e)
     SELECT days.d AS day, COALESCE(s.net,0) AS net_cents, ROUND(COALESCE(c.cost,0)) AS cost_cents, COALESCE(e.exp,0) AS expenses_cents
     FROM days LEFT JOIN s ON s.d = days.d LEFT JOIN c ON c.d = days.d LEFT JOIN e ON e.d = days.d ORDER BY days.d`,
    ...range, ...range, ...range,
  );

  const expenseTotal = expenses.reduce((s, e) => s + e.amount_cents, 0);
  const gross = sales.net_cents - Math.round(cogs);
  res.json({
    from,
    to,
    sales,
    cogs_cents: Math.round(cogs),
    waste_cents: Math.round(waste),
    gross_profit_cents: gross,
    expenses,
    expenses_cents: expenseTotal,
    net_profit_cents: gross - Math.round(waste) - expenseTotal,
    purchases,
    noRecipe,
    byDay,
  });
});

export default r;
