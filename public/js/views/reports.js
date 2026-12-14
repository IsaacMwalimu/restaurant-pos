// Reports: sales for a date range, profit & loss, and CSV exports.
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, money, amount, showError, methodLabel, todayStr, timeFmt, icon, pageHead, btn, stat, compact, download, fig } from '../ui.js';
import { printHtml, summaryHtml } from '../print.js';
import { showOrderDetail } from './orders.js';
import { columnChart } from '../charts.js';

function presets() {
  const now = new Date();
  const d = (offset) => { const x = new Date(now); x.setDate(x.getDate() + offset); return todayStr(x); };
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  return [
    ['Today', d(0), d(0)],
    ['Yesterday', d(-1), d(-1)],
    ['This week', todayStr(monday), d(0)],
    ['Last 7 days', d(-6), d(0)],
    ['This month', todayStr(new Date(now.getFullYear(), now.getMonth(), 1)), d(0)],
    ['Last month', todayStr(new Date(now.getFullYear(), now.getMonth() - 1, 1)), todayStr(new Date(now.getFullYear(), now.getMonth(), 0))],
  ];
}

const EXPORTS = [
  ['orders', 'Orders', 'One row per bill: totals, tax, discount, how it was paid', true],
  ['items', 'Items sold', 'One row per line on paid bills, with options', true],
  ['payments', 'Payments', 'Every payment with method, reference and shift', true],
  ['expenses', 'Expenses', 'Running costs recorded in the period', true],
  ['purchases', 'Purchases', 'Purchase orders created in the period', true],
  ['stock', 'Stock levels', 'Current stock, unit cost and value (today)', false],
  ['customers', 'Customers', 'Customers, credit limits and balances (today)', false],
];

export default function reportsView(root, arg) {
  let tab = ['sales', 'profit', 'export'].includes(arg) ? arg : 'sales';
  let from = tab === 'profit' ? todayStr(new Date(new Date().getFullYear(), new Date().getMonth(), 1)) : todayStr();
  let to = todayStr();
  let report = null;
  const out = h('div', {});
  const tabsEl = h('div', { class: 'tabs' });
  const actions = h('div', { class: 'row' });
  const fromIn = h('input', { type: 'date', value: from, onchange: (e) => { from = e.target.value; load(); } });
  const toIn = h('input', { type: 'date', value: to, onchange: (e) => { to = e.target.value; load(); } });
  const presetRow = h('div', { class: 'seg' });

  mount(root, h('div', { class: 'page' },
    pageHead('Reports', null, actions),
    tabsEl,
    h('div', { class: 'toolbar' },
      h('label', { class: 'field', style: { width: '170px' } }, h('span', {}, 'From'), fromIn),
      h('label', { class: 'field', style: { width: '170px' } }, h('span', {}, 'To'), toIn),
      presetRow,
    ),
    out,
  ));

  function renderChrome() {
    mount(tabsEl, [['sales', 'Sales'], ['profit', 'Profit'], ['export', 'Export data']].map(([k, l]) =>
      h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; history.replaceState(null, '', `#/reports/${k}`); load(); } }, l)));
    mount(presetRow, presets().map(([label, f, t]) =>
      h('button', { class: from === f && to === t ? 'on' : '', onclick: () => { from = f; to = t; fromIn.value = f; toIn.value = t; load(); } }, label)));
    mount(actions, tab === 'sales' ? btn('Print summary', 'printer', { onclick: () => report && printHtml(summaryHtml(report)) }) : null);
  }

  function tableCard(title, headers, rows, empty = 'Nothing in this period.') {
    return h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, title)),
      rows.length
        ? h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
            h('thead', {}, h('tr', {}, headers.map((x, i) => h('th', { class: i > 0 ? 'num' : '' }, x)))),
            h('tbody', {}, rows),
          ))
        : h('div', { class: 'empty' }, empty),
    );
  }

  function barRow(label, value, max, cells, onclick) {
    const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
    return h('tr', { class: onclick ? 'clickable' : '', onclick },
      h('td', { class: 'bar-cell' }, h('div', { class: 'bar', style: { width: `calc(${pct}% - 12px)` } }), h('span', {}, label)),
      cells.map((c) => h('td', { class: 'num' }, c)),
    );
  }

  function renderSales(r) {
    const t = r.totals;
    const s = store.settings;
    const maxItem = Math.max(0, ...r.topItems.map((i) => i.qty));
    const maxCat = Math.max(0, ...r.byCategory.map((x) => x.amount_cents));
    const maxStaff = Math.max(0, ...r.byStaff.map((x) => x.total_cents));
    const hours = [];
    if (r.byHour.length) {
      const map = new Map(r.byHour.map((x) => [x.hour, x]));
      const lo = Math.min(...r.byHour.map((x) => x.hour));
      const hi = Math.max(...r.byHour.map((x) => x.hour));
      for (let hr = lo; hr <= hi; hr++) hours.push({ label: String(hr), title: `${String(hr).padStart(2, '0')}:00`, value: map.get(hr)?.total_cents || 0 });
    }
    mount(out,
      h('div', { class: 'stats' },
        stat('Total sales', fig(t.total_cents), `${t.orders} paid orders`),
        stat('Average order', fig(t.orders ? Math.round(t.total_cents / t.orders) : 0), t.guests ? `${t.guests} guests` : null),
        stat(`${s.tax_label || 'Tax'} collected`, fig(t.tax_cents), `Sales excl. tax ${amount(t.total_cents - t.tax_cents)}`),
        stat('Discounts & deals', fig(t.discount_cents + (t.promo_cents || 0)), t.promo_cents ? `${amount(t.promo_cents)} from deals · gross ${amount(t.gross_cents)}` : `Gross ${amount(t.gross_cents)}`),
        t.service_cents > 0 && stat(s.service_charge_label || 'Service charge', fig(t.service_cents), 'Included in total sales'),
        r.tips_cents > 0 && stat('Tips', fig(r.tips_cents), 'On top of sales — owed to staff'),
        stat('Expected cash', fig(r.cash.expected_cents), r.cash.tips_cents ? 'Cash sales + cash tips + repayments − refunds' : 'Cash sales + repayments − refunds'),
        stat('Credit outstanding', fig(r.outstanding.amount_cents), `${r.outstanding.customers} customers`),
      ),
      r.open.orders > 0 && h('div', { class: 'shift-banner' }, icon('clock', 18), `${r.open.orders} bill(s) worth ${money(r.open.total_cents)} are still open and not counted above.`),
      hours.length > 1 && h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('div', { class: 'card-head' }, h('h3', {}, 'Sales by hour')),
        columnChart({ data: hours, series: ['Sales'], yFormat: (v) => compact(v), tipFormat: (v) => money(v), height: 200 })),
      h('div', { class: 'report-grid' },
        tableCard('Payments', ['Method', 'Count', 'Amount'],
          r.byMethod.map((m) => h('tr', {}, h('td', {}, methodLabel(m.method)), h('td', { class: 'num' }, m.count), h('td', { class: 'num' }, amount(m.amount_cents))))
            .concat(r.repayments.map((m) => h('tr', {}, h('td', {}, `Credit repayment · ${methodLabel(m.method)}`), h('td', { class: 'num' }, m.count), h('td', { class: 'num' }, amount(m.amount_cents)))))),
        tableCard('Best sellers', ['Item', 'Qty', 'Sales'], r.topItems.map((i) => barRow(i.name, i.qty, maxItem, [i.qty, amount(i.amount_cents)]))),
        tableCard('Sales by category', ['Category', 'Qty', 'Sales'], r.byCategory.map((c) => barRow(c.name, c.amount_cents, maxCat, [c.qty, amount(c.amount_cents)]))),
        tableCard('Sales by staff', ['Staff', 'Orders', 'Tips', 'Sales'], r.byStaff.map((x) => barRow(x.name, x.total_cents, maxStaff, [x.orders, x.tip_cents ? amount(x.tip_cents) : '—', amount(x.total_cents)]))),
        r.deals?.length > 0 && tableCard('Deals used', ['Deal', 'Qty', 'Sold for'],
          r.deals.map((x) => h('tr', {}, h('td', {}, x.name, x.saved_cents > 0 && h('div', { class: 'small muted' }, `${amount(x.saved_cents)} off menu prices`)), h('td', { class: 'num' }, x.qty), h('td', { class: 'num' }, amount(x.amount_cents))))),
        tableCard('Dine-in vs takeaway', ['Type', 'Orders', 'Sales'],
          r.byType.map((x) => h('tr', {}, h('td', {}, x.type === 'dine_in' ? 'Dine-in' : 'Takeaway'), h('td', { class: 'num' }, x.orders), h('td', { class: 'num' }, amount(x.total_cents))))),
        tableCard(`Voids · ${r.voidedOrders.length} bills, ${r.voidedItems.lines} items (${amount(r.voidedItems.amount_cents)})`, ['Bill', 'Time', 'Amount'],
          r.voidedOrders.map((v) =>
            h('tr', { class: 'clickable', onclick: () => showOrderDetail(v.id, load) },
              h('td', {}, `#${v.id}${v.was_paid ? ' (refund)' : ''}`, h('div', { class: 'small muted' }, `${v.void_reason || ''} · ${v.voided_by || ''}`)),
              h('td', { class: 'num' }, timeFmt(v.voided_at)),
              h('td', { class: 'num' }, amount(v.total_cents)))),
          'No voided bills.'),
      ),
    );
  }

  function renderProfit(p) {
    const row = (label, cents, cls = '', neg = false) => h('tr', { class: cls }, h('td', {}, label), h('td', { class: `num ${cls === 'total' ? (cents < 0 ? 'bad-text' : 'ok-text') : ''}` }, `${neg && cents ? '−' : ''}${amount(cents)}`));
    const margin = p.sales.net_cents ? Math.round((p.gross_profit_cents / p.sales.net_cents) * 100) : 0;
    const days = p.byDay.map((d) => ({
      label: d.day.slice(8),
      title: new Date(`${d.day}T12:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }),
      value: Math.max(0, d.net_cents - d.cost_cents - d.expenses_cents),
    }));
    mount(out,
      h('div', { class: 'stats' },
        stat('Sales excl. tax', fig(p.sales.net_cents), `${p.sales.orders} paid orders`),
        stat('Gross profit', fig(p.gross_profit_cents), `${margin}% after ingredients`),
        stat('Expenses', fig(p.expenses_cents), `${p.expenses.length} categories`),
        h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Net profit'),
          h('div', { class: `value ${p.net_profit_cents < 0 ? 'bad-text' : 'ok-text'}` }, money(p.net_profit_cents)),
          h('div', { class: 'sub' }, 'After ingredients, waste and expenses')),
      ),
      p.noRecipe.length > 0 && h('div', { class: 'shift-banner' }, icon('alert', 18),
        h('span', {}, `${p.noRecipe.length} item(s) sold without a recipe (${amount(p.noRecipe.reduce((s, x) => s + x.amount_cents, 0))} of sales) have no ingredient cost, so profit looks higher than it is. Add recipes under Menu.`)),
      h('div', { class: 'report-grid' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Profit & loss'), h('span', { class: 'spacer' }), h('span', { class: 'sub' }, `${p.from}${p.to !== p.from ? ` to ${p.to}` : ''}`)),
          h('table', { class: 'data pl-table' }, h('tbody', {},
            row('Sales (excl. tax)', p.sales.net_cents),
            row('Ingredients used', p.cogs_cents, 'sub', true),
            row('Gross profit', p.gross_profit_cents, 'total'),
            row('Waste & spoilage', p.waste_cents, 'sub', true),
            p.expenses.map((e) => row(e.category, e.amount_cents, 'sub', true)),
            row('Net profit', p.net_profit_cents, 'total'),
          )),
          h('div', { class: 'card-pad small muted' },
            `Stock bought in this period: ${money(p.purchases.amount_cents)} (${p.purchases.count} purchases). Purchases aren’t subtracted directly — ingredients count as a cost when they’re used.`),
        ),
        h('div', { class: 'stack' },
          days.length > 1 && h('div', { class: 'card' },
            h('div', { class: 'card-head' }, h('h3', {}, 'Profit by day'), h('span', { class: 'spacer' }), h('span', { class: 'sub' }, 'Loss days show as zero')),
            columnChart({ data: days, series: ['Profit'], yFormat: (v) => compact(v), tipFormat: (v) => money(v), height: 200, labelEvery: days.length > 16 ? 3 : 1 })),
          p.noRecipe.length > 0 && tableCard('Sold without a recipe', ['Item', 'Qty', 'Sales'],
            p.noRecipe.slice(0, 10).map((x) => h('tr', {}, h('td', {}, x.name), h('td', { class: 'num' }, x.qty), h('td', { class: 'num' }, amount(x.amount_cents))))),
        ),
      ),
    );
  }

  function renderExport() {
    mount(out,
      h('p', { class: 'muted', style: { marginBottom: '14px' } }, `Downloads open in Excel, Google Sheets or any spreadsheet. Dated exports use ${from}${to !== from ? ` to ${to}` : ''}.`),
      h('div', { class: 'card' }, h('table', { class: 'data' }, h('tbody', {}, EXPORTS.map(([kind, label, sub, dated]) =>
        h('tr', {},
          h('td', {}, h('div', { class: 'row nowrap' }, icon('download', 18), h('div', {}, h('strong', {}, label), h('div', { class: 'small muted' }, sub)))),
          h('td', { class: 'right' }, btn('Download CSV', 'download', { class: 'sm', onclick: () => download(`/api/export/${kind}${dated ? `?from=${from}&to=${to}` : ''}`) })),
        ))))),
    );
  }

  async function load() {
    renderChrome();
    try {
      if (tab === 'sales') {
        report = await api('GET', `/api/reports/summary?from=${from}&to=${to}`);
        renderSales(report);
      } else if (tab === 'profit') {
        renderProfit(await api('GET', `/api/reports/profit?from=${from}&to=${to}`));
      } else {
        renderExport();
      }
    } catch (e) {
      showError(e);
    }
  }

  load();
}
