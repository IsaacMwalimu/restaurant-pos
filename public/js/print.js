// Printable documents sized for 80mm thermal printers (also fine on A4).
import { store } from './store.js';
import { amount, dateTimeFmt, methodLabel, orderTitle } from './ui.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const CSS = `
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 4mm 4mm 8mm; width: 80mm; font: 12px/1.35 ui-monospace, Consolas, 'Courier New', monospace; color: #000; }
  .c { text-align: center; }
  .b { font-weight: 700; }
  .big { font-size: 16px; }
  .xl { font-size: 22px; font-weight: 700; }
  hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
  table { width: 100%; border-collapse: collapse; }
  td { vertical-align: top; padding: 1px 0; }
  td.r { text-align: right; white-space: nowrap; padding-left: 6px; }
  td.q { width: 28px; }
  .note { font-size: 11px; padding-left: 28px; }
  .void { text-decoration: line-through; }
`;

function doc(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

export function printHtml(html) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const d = frame.contentDocument;
  d.open();
  d.write(html);
  d.close();
  setTimeout(() => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 1500);
  }, 60);
}

function header() {
  const s = store.settings;
  return `
    <div class="c b big">${esc(s.business_name)}</div>
    ${s.address ? `<div class="c">${esc(s.address)}</div>` : ''}
    ${s.phone ? `<div class="c">Tel: ${esc(s.phone)}</div>` : ''}
    ${s.tax_id ? `<div class="c">${esc(s.tax_label || 'Tax')} PIN: ${esc(s.tax_id)}</div>` : ''}
    <hr>`;
}

function lines(order, { showVoid = false } = {}) {
  const rows = order.items
    .filter((i) => showVoid || i.status !== 'void')
    .map((i) => `
      <tr class="${i.status === 'void' ? 'void' : ''}"><td class="q">${i.qty}x</td><td>${esc(i.name)}</td><td class="r">${amount(i.qty * i.price_cents)}</td></tr>
      ${(i.modifiers || []).map((m) => `<tr><td></td><td colspan="2" class="note">+ ${esc(m.name)}${m.price_cents ? ` (${amount(m.price_cents)})` : ''}</td></tr>`).join('')}
      ${i.promo_name ? `<tr><td></td><td colspan="2" class="note">* ${esc(i.promo_name)}${i.base_price_cents > i.price_cents ? ` (was ${amount(i.base_price_cents)})` : ''}</td></tr>` : ''}
      ${i.note ? `<tr><td></td><td colspan="2" class="note">- ${esc(i.note)}</td></tr>` : ''}`)
    .join('');
  return `<table>${rows}</table>`;
}

function totals(order) {
  const s = store.settings;
  const rate = Number(s.tax_rate) || 0;
  const taxName = `${s.tax_label || 'Tax'} ${rate}%${s.tax_inclusive === '1' ? ' (incl.)' : ''}`;
  return `
    <table>
      <tr><td>Subtotal</td><td class="r">${amount(order.subtotal_cents)}</td></tr>
      ${order.promo_cents ? `<tr><td>Deals</td><td class="r">-${amount(order.promo_cents)}</td></tr>` : ''}
      ${order.discount_cents ? `<tr><td>Discount${order.discount_type === 'percent' ? ` (${order.discount_value}%)` : ''}</td><td class="r">-${amount(order.discount_cents)}</td></tr>` : ''}
      ${order.service_cents ? `<tr><td>${esc(s.service_charge_label || 'Service charge')} ${Math.round(order.service_rate * 100) / 100}%</td><td class="r">${amount(order.service_cents)}</td></tr>` : ''}
      ${rate ? `<tr><td>${esc(taxName)}</td><td class="r">${amount(order.tax_cents)}</td></tr>` : ''}
      <tr class="b big"><td>TOTAL ${esc(s.currency)}</td><td class="r">${amount(order.total_cents)}</td></tr>
    </table>`;
}

function orderMeta(order) {
  return `
    <table>
      <tr><td>Order #${order.id}</td><td class="r">${esc(orderTitle(order))}</td></tr>
      <tr><td>${esc(dateTimeFmt(order.closed_at || order.created_at))}</td><td class="r">${esc(order.user_name || '')}</td></tr>
      ${order.guests ? `<tr><td>Guests: ${order.guests}</td><td></td></tr>` : ''}
      ${order.customer_name ? `<tr><td colspan="2">Customer: ${esc(order.customer_name)}</td></tr>` : ''}
    </table><hr>`;
}

export function receiptHtml(order, { copy = false } = {}) {
  const pays = order.payments
    .map((p) => `
      <tr><td>${esc(methodLabel(p.method))}${p.reference ? ` <span>${esc(p.reference)}</span>` : ''}</td><td class="r">${amount(p.tendered_cents ?? p.amount_cents + (p.tip_cents || 0))}</td></tr>
      ${p.method === 'account' && p.customer_name ? `<tr><td colspan="2" class="note">charged to ${esc(p.customer_name)}</td></tr>` : ''}
      ${p.tip_cents ? `<tr><td colspan="2" class="note">incl. tip ${amount(p.tip_cents)}</td></tr>` : ''}`)
    .join('');
  const change = order.change_cents || 0;
  const body = `
    ${header()}
    ${order.status === 'void' ? '<div class="c xl">*** VOID ***</div><hr>' : ''}
    ${copy ? '<div class="c b">-- COPY --</div>' : ''}
    ${orderMeta(order)}
    ${lines(order)}
    <hr>
    ${totals(order)}
    <hr>
    <table>${pays}${change ? `<tr class="b"><td>Change</td><td class="r">${amount(change)}</td></tr>` : ''}</table>
    <hr>
    ${store.settings.receipt_footer ? `<div class="c">${esc(store.settings.receipt_footer)}</div>` : ''}
  `;
  return doc(`Receipt #${order.id}`, body);
}

export function billHtml(order) {
  const body = `
    ${header()}
    <div class="c b big">BILL</div>
    ${orderMeta(order)}
    ${lines(order)}
    <hr>
    ${totals(order)}
    ${order.paid_cents ? `<table><tr><td>Paid</td><td class="r">${amount(order.paid_cents)}</td></tr><tr class="b"><td>Balance due</td><td class="r">${amount(order.balance_cents)}</td></tr></table>` : ''}
    <hr>
    <div class="c">This is not a receipt</div>
  `;
  return doc(`Bill #${order.id}`, body);
}

export function kitchenTicketHtml(order, items) {
  const rows = items
    .map((i) => `
      <tr class="big b"><td class="q">${i.qty}x</td><td>${esc(i.name)}</td></tr>
      ${(i.modifiers || []).map((m) => `<tr><td></td><td class="b">+ ${esc(m.name)}</td></tr>`).join('')}
      ${i.note ? `<tr><td></td><td class="b">** ${esc(i.note)}</td></tr>` : ''}`)
    .join('');
  const body = `
    <div class="c xl">${esc(orderTitle(order))}</div>
    <div class="c">Order #${order.id} · ${esc(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</div>
    <div class="c">${esc(order.user_name || '')}${order.guests ? ` · ${order.guests} guests` : ''}</div>
    <hr>
    <table>${rows}</table>
    <hr>
  `;
  return doc(`Kitchen #${order.id}`, body);
}

/** X report (shift still open) or Z report (shift closed). */
export function shiftReportHtml(s, { interim = false } = {}) {
  const row = (label, cents, cls = '') => `<tr class="${cls}"><td>${esc(label)}</td><td class="r">${amount(cents)}</td></tr>`;
  const c = s.cash;
  const body = `
    ${header()}
    <div class="c b big">${interim || s.status === 'open' ? 'X REPORT (shift open)' : 'Z REPORT'}</div>
    <div class="c">Shift #${s.id}</div>
    <hr>
    <table>
      <tr><td>Opened</td><td class="r">${esc(dateTimeFmt(s.opened_at))}</td></tr>
      <tr><td>By</td><td class="r">${esc(s.opened_by_name || '')}</td></tr>
      ${s.closed_at ? `<tr><td>Closed</td><td class="r">${esc(dateTimeFmt(s.closed_at))}</td></tr><tr><td>By</td><td class="r">${esc(s.closed_by_name || '')}</td></tr>` : ''}
      <tr><td>Paid orders</td><td class="r">${s.orders}</td></tr>
    </table>
    <hr><div class="b">Takings</div>
    <table>${s.payments.map((p) => row(`${methodLabel(p.method)} (${p.count})`, p.amount_cents)).join('') || '<tr><td>None</td></tr>'}
      ${row('Total', s.total_sales_cents, 'b')}</table>
    ${s.tips_cents ? `<hr><div class="b">Tips (owed to staff)</div><table>${(s.tips_by_staff || []).map((t) => row(t.name || '—', t.tip_cents)).join('')}${row('Total tips', s.tips_cents, 'b')}${c.tips_cents ? row('of which cash, in drawer', c.tips_cents) : ''}</table>` : ''}
    ${s.repayments.length ? `<hr><div class="b">Credit repayments</div><table>${s.repayments.map((p) => row(methodLabel(p.method), p.amount_cents)).join('')}</table>` : ''}
    ${s.movements.length ? `<hr><div class="b">Cash in / out</div><table>${s.movements.map((m) => row(`${m.type === 'in' ? '+' : '-'} ${m.reason}`, m.type === 'in' ? m.amount_cents : -m.amount_cents)).join('')}</table>` : ''}
    <hr><div class="b">Drawer</div>
    <table>
      ${row('Opening float', c.float_cents)}
      ${row('Cash sales', c.sales_cents)}
      ${c.tips_cents ? row('Cash tips', c.tips_cents) : ''}
      ${c.repayments_cents ? row('Cash repayments', c.repayments_cents) : ''}
      ${c.in_cents ? row('Cash in', c.in_cents) : ''}
      ${c.out_cents ? row('Cash out', -c.out_cents) : ''}
      ${row('Expected', s.expected_cents ?? c.expected_cents, 'b')}
      ${s.counted_cents != null ? row('Counted', s.counted_cents, 'b') : ''}
      ${s.variance_cents != null ? row(s.variance_cents < 0 ? 'SHORT' : s.variance_cents > 0 ? 'OVER' : 'Difference', s.variance_cents, 'b big') : ''}
    </table>
    ${s.note ? `<hr><div>Note: ${esc(s.note)}</div>` : ''}
    <hr><div class="c">Printed ${esc(new Date().toLocaleString())}</div>
  `;
  return doc(`Shift #${s.id}`, body);
}

export function purchaseOrderHtml(po) {
  const body = `
    ${header()}
    <div class="c b big">PURCHASE ORDER #${po.id}</div>
    <div class="c">${esc(dateTimeFmt(po.created_at))}</div>
    <hr>
    <div>Supplier: <b>${esc(po.supplier_name || '—')}</b></div>
    ${po.supplier_phone ? `<div>Tel: ${esc(po.supplier_phone)}</div>` : ''}
    ${po.reference ? `<div>Ref: ${esc(po.reference)}</div>` : ''}
    <hr>
    <table>${po.items.map((l) => `<tr><td>${esc(l.name)}<br><span class="note">${l.qty} ${esc(l.unit)} x ${amount(l.unit_cost_cents)}</span></td><td class="r">${amount(Math.round(l.qty * l.unit_cost_cents))}</td></tr>`).join('')}</table>
    <hr>
    <table><tr class="b big"><td>TOTAL</td><td class="r">${amount(po.total_cents)}</td></tr></table>
    ${po.note ? `<hr><div>${esc(po.note)}</div>` : ''}
  `;
  return doc(`Purchase #${po.id}`, body);
}

export function summaryHtml(r) {
  const row = (label, cents, cls = '') => `<tr class="${cls}"><td>${esc(label)}</td><td class="r">${amount(cents)}</td></tr>`;
  const body = `
    ${header()}
    <div class="c b big">SALES SUMMARY</div>
    <div class="c">${esc(r.from)}${r.to !== r.from ? ` to ${esc(r.to)}` : ''}</div>
    <div class="c">Printed ${esc(new Date().toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</div>
    <hr>
    <table>
      <tr><td>Orders</td><td class="r">${r.totals.orders}</td></tr>
      ${row('Gross sales', r.totals.gross_cents)}
      ${r.totals.promo_cents ? row('Deals', -r.totals.promo_cents) : ''}
      ${row('Discounts', -r.totals.discount_cents)}
      ${r.totals.service_cents ? row(store.settings.service_charge_label || 'Service charge', r.totals.service_cents) : ''}
      ${row(`${store.settings.tax_label || 'Tax'}`, r.totals.tax_cents)}
      ${row('Total sales', r.totals.total_cents, 'b')}
    </table>
    <hr><div class="b">Payments</div>
    <table>${r.byMethod.map((m) => row(`${methodLabel(m.method)} (${m.count})`, m.amount_cents)).join('') || '<tr><td>None</td></tr>'}</table>
    ${r.tips_cents ? `<table>${row('Tips (not in sales)', r.tips_cents)}</table>` : ''}
    ${r.repayments.length ? `<hr><div class="b">Credit repayments</div><table>${r.repayments.map((m) => row(methodLabel(m.method), m.amount_cents)).join('')}</table>` : ''}
    <hr>
    <table>
      ${row('Cash sales', r.cash.sales_cents)}
      ${r.cash.tips_cents ? row('Cash tips', r.cash.tips_cents) : ''}
      ${row('Cash repayments', r.cash.repayments_cents)}
      ${r.cash.refunds_cents ? row('Cash refunds', -r.cash.refunds_cents) : ''}
      ${row('Expected cash', r.cash.expected_cents, 'b')}
    </table>
    <hr>
    <table>
      <tr><td>Voided orders</td><td class="r">${r.voidedOrders.length}</td></tr>
      <tr><td>Voided items</td><td class="r">${r.voidedItems.lines}</td></tr>
      <tr><td>Open orders now</td><td class="r">${r.open.orders}</td></tr>
    </table>
  `;
  return doc('Sales summary', body);
}
