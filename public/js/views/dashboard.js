// Manager dashboard: today at a glance, 30-day trend, peak hours, best sellers, alerts.
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, money, amount, showError, icon, pageHead, emptyState, delta, compact, methodLabel, btn, fig, skeleton } from '../ui.js';
import { columnChart, hbarList, segmentBar, sparkline } from '../charts.js';

const METHOD_COLOR = { cash: ['var(--series-1)', '#fff'], mobile: ['var(--series-2)', '#fff'], card: ['var(--series-3)', '#fff'], account: ['var(--series-4)', '#0b0b0b'] };

export default function dashboardView(root) {
  const body = h('div', { class: 'stack', style: { gap: '16px' } },
    skeleton([[1, 190], [4, 88]], { cols: '1.3fr 1fr 1fr' }),
    skeleton([[2, 260]], { cols: '2fr 1fr' }));
  let timer = null;
  mount(root, h('div', { class: 'page' },
    pageHead('Dashboard', new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      btn('Refresh', 'refresh', { class: 'ghost', onclick: () => load() })),
    body,
  ));

  async function load() {
    try {
      render(await api('GET', '/api/dashboard'));
    } catch (e) {
      showError(e);
    }
  }

  function render(d) {
    const t = d.todayStats;
    const y = d.yesterdayStats;
    const avg = t.orders ? Math.round(t.total_cents / t.orders) : 0;
    const yAvg = y.orders ? Math.round(y.total_cents / y.orders) : 0;

    // 30 days, filling empty days with zero so gaps read as gaps.
    const days = [];
    const byDay = new Map(d.daily.map((x) => [x.day, x]));
    for (let i = 29; i >= 0; i--) {
      const dt = new Date();
      dt.setDate(dt.getDate() - i);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      days.push({
        label: dt.getDate() === 1 || i === 29 ? dt.toLocaleDateString([], { day: 'numeric', month: 'short' }) : String(dt.getDate()),
        title: dt.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }),
        value: byDay.get(key)?.total_cents || 0,
      });
    }

    // Hours with activity today or yesterday, at least 8am–10pm.
    const hrsUsed = [...d.hourlyToday, ...d.hourlyYesterday].map((x) => x.hour);
    const from = Math.min(8, ...hrsUsed);
    const to = Math.max(22, ...hrsUsed);
    const tMap = new Map(d.hourlyToday.map((x) => [x.hour, x.total_cents]));
    const yMap = new Map(d.hourlyYesterday.map((x) => [x.hour, x.total_cents]));
    const hours = [];
    for (let hr = from; hr <= to; hr++) hours.push({ label: `${hr}`, title: `${String(hr).padStart(2, '0')}:00–${String(hr + 1).padStart(2, '0')}:00`, value: tMap.get(hr) || 0 });

    const mon = d.month;
    const monthProfit = mon.net_sales_cents - mon.cogs_cents - mon.expenses_cents;
    const payTotal = d.payments.reduce((s, p) => s + p.amount_cents, 0);

    mount(body,
      d.shift
        ? null
        : store.settings.require_shift_for_cash === '1' && h('div', { class: 'shift-banner' }, icon('alert', 20), 'No cash shift is open right now.', h('span', { class: 'spacer' }),
            h('a', { href: '#/shifts', class: 'btn sm' }, 'Go to Cash')),
      h('div', { class: 'hero' },
        h('div', { class: 'card hero-figure' },
          h('div', { class: 'label' }, 'Sales today'),
          h('div', { class: 'trend' },
            h('div', { class: 'value' }, fig(t.total_cents)),
            h('div', { class: 'right' },
              sparkline(days.slice(-14).map((x) => x.value), { width: 170, height: 52, title: 'Sales over the last 14 days' }),
              h('div', { class: 'tiny muted strong', style: { marginTop: '2px' } }, 'Last 14 days'))),
          h('div', { class: 'meta' },
            d.yesterdaySoFar
              ? h('span', {}, delta(t.total_cents, d.yesterdaySoFar), ` vs. ${money(d.yesterdaySoFar)} by this time yesterday`)
              : h('span', {}, 'No sales by this time yesterday to compare with'),
          ),
          h('div', { class: 'meta' },
            h('span', {}, h('b', {}, t.orders), ' paid orders'),
            h('span', {}, h('b', {}, money(avg)), ' average'),
            t.guests > 0 && h('span', {}, h('b', {}, t.guests), ' guests'),
          ),
        ),
        h('div', { class: 'stats', style: { marginBottom: 0, gridTemplateColumns: 'repeat(2, 1fr)' } },
          h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Open bills'), h('div', { class: 'value' }, d.open.orders), h('div', { class: 'sub' }, `${money(d.open.total_cents)} not yet paid`)),
          h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Kitchen tickets waiting'), h('div', { class: 'value' }, d.kitchenTickets), h('a', { class: 'sub', href: '#/kitchen' }, 'Open kitchen screen')),
          h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Cash in drawer'), h('div', { class: 'value' }, d.shift ? fig(d.shift.cash.expected_cents) : '—'), h('div', { class: 'sub' }, d.shift ? `Shift #${d.shift.id} open` : 'No open shift')),
          h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Average order'), h('div', { class: 'value' }, fig(avg)), h('div', { class: 'sub' }, delta(avg, yAvg) || 'No orders yesterday', yAvg ? ' vs. yesterday' : '')),
        ),
      ),
      h('div', { class: 'dash-grid' },
        h('div', { class: 'card span-8' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Sales, last 30 days'), h('span', { class: 'spacer' }),
            h('span', { class: 'sub' }, `${money(days.reduce((s, x) => s + x.value, 0))} total`)),
          columnChart({ data: days, series: ['Sales'], yFormat: (v) => compact(v), tipFormat: (v) => money(v), labelEvery: 5, height: 230 }),
        ),
        h('div', { class: 'card span-4' },
          h('div', { class: 'card-head' }, h('h3', {}, 'This month so far')),
          h('table', { class: 'data pl-table' }, h('tbody', {},
            h('tr', {}, h('td', {}, 'Sales (excl. tax)'), h('td', { class: 'num' }, amount(mon.net_sales_cents))),
            h('tr', { class: 'sub' }, h('td', {}, 'Ingredients used'), h('td', { class: 'num' }, `−${amount(mon.cogs_cents)}`)),
            h('tr', { class: 'sub' }, h('td', {}, 'Expenses'), h('td', { class: 'num' }, `−${amount(mon.expenses_cents)}`)),
            h('tr', { class: 'total' }, h('td', {}, 'Profit'), h('td', { class: `num ${monthProfit < 0 ? 'bad-text' : 'ok-text'}` }, amount(monthProfit))),
          )),
          h('div', { class: 'card-pad', style: { paddingTop: '6px' } }, h('a', { href: '#/reports/profit', class: 'small strong' }, 'See the full profit report')),
        ),
        h('div', { class: 'card span-7' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Sales by hour')),
          columnChart({
            data: hours,
            compare: hours.map((x) => yMap.get(Number(x.label)) || 0),
            series: ['Today', 'Yesterday'],
            yFormat: (v) => compact(v),
            tipFormat: (v) => money(v),
            labelEvery: hours.length > 16 ? 2 : 1,
            height: 220,
          }),
        ),
        h('div', { class: 'card span-5' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Payments today'), h('span', { class: 'spacer' }), h('span', { class: 'sub' }, money(payTotal))),
          d.payments.length
            ? segmentBar(d.payments.sort((a, b) => b.amount_cents - a.amount_cents).map((p) => ({
                name: methodLabel(p.method), value: p.amount_cents, label: amount(p.amount_cents),
                color: METHOD_COLOR[p.method][0], ink: METHOD_COLOR[p.method][1],
              })))
            : emptyState('cash', 'No payments yet today.'),
        ),
        h('div', { class: 'card span-6' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Best sellers, last 7 days')),
          d.topItems.length
            ? hbarList(d.topItems.map((i) => ({ name: i.name, value: i.qty, label: `${i.qty} sold · ${amount(i.amount_cents)}` })))
            : emptyState('star', 'Nothing sold in the last week yet.'),
        ),
        h('div', { class: 'card span-6' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Running low'), h('span', { class: 'spacer' }),
            d.lowStock.length > 0 && h('a', { href: '#/purchases', class: 'btn sm' }, icon('truck', 16), 'Order stock')),
          d.lowStock.length
            ? h('table', { class: 'data' }, h('tbody', {}, d.lowStock.map((s) =>
                h('tr', {},
                  h('td', {}, h('strong', {}, s.name)),
                  h('td', { class: 'num' }, `${Math.round(s.qty * 100) / 100} ${s.unit}`),
                  h('td', {}, h('span', { class: `badge ${s.qty <= 0 ? 'danger' : 'warn'}` }, icon(s.qty <= 0 ? 'x' : 'alert', 12), s.qty <= 0 ? 'Out' : 'Low')),
                ))))
            : emptyState('check', 'All stock is above its reorder level.'),
        ),
        d.credit.amount_cents > 0 && h('div', { class: 'card span-12 card-pad row' },
          icon('book', 20), h('span', {}, h('strong', {}, money(d.credit.amount_cents)), ` is owed by ${d.credit.customers} customer${d.credit.customers === 1 ? '' : 's'} on credit.`),
          h('span', { class: 'spacer' }), h('a', { href: '#/customers', class: 'btn sm' }, 'See customers')),
      ),
    );
  }

  load();
  timer = setInterval(() => !document.querySelector('.overlay') && load(), 60000);
  return () => clearInterval(timer);
}
