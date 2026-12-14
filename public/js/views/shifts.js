// Cash drawer: open a shift with a float, cash in/out, close with a denomination count.
import { api, withApproval } from '../api.js';
import { store, can } from '../store.js';
import {
  h, mount, money, amount, modal, formModal, toast, showError, pageHead, emptyState,
  dateTimeFmt, timeFmt, methodLabel, parseMoney, centsToInput, btn, fig,
} from '../ui.js';
import { printHtml, shiftReportHtml } from '../print.js';

/** Opens the "start a shift" dialog. Resolves the new shift, or null. */
export function openShiftDialog(reason) {
  return formModal({
    title: 'Open a shift',
    size: 'narrow',
    fields: [
      { name: 'opening_float_cents', label: `Cash in the drawer now (${store.settings.currency})`, type: 'money', value: 0, emptyValue: 0,
        help: 'Count the starting float — the change you begin with.' },
    ],
    extraBody: reason ? [h('p', { class: 'muted', style: { margin: 0 } }, reason)] : [],
    submitLabel: 'Open shift',
    onSubmit: async (v) => {
      const s = await api('POST', '/api/shifts/open', v);
      toast('Shift opened', 'ok');
      return s;
    },
  });
}

/** Denomination counter; resolves counted cents or null. */
function countDialog(expected) {
  return new Promise((resolve) => {
    const dens = String(store.settings.cash_denominations || '1000,500,200,100,50,20,10,5,1').split(',').map(Number).filter((n) => n > 0);
    const counts = new Map(dens.map((d) => [d, '']));
    let result = null;
    const totalEl = h('div', { class: 'change-box' });
    const direct = h('input', { class: 'amount-input', inputmode: 'decimal', placeholder: 'Or type the total', oninput: () => update() });
    const total = () => {
      const typed = parseMoney(direct.value);
      if (direct.value.trim() && !Number.isNaN(typed)) return typed;
      return dens.reduce((s, d) => s + Math.round(d * 100) * (Number(counts.get(d)) || 0), 0);
    };
    function update() {
      const t = total();
      const diff = t - expected;
      totalEl.className = `change-box${diff < 0 ? ' short' : ''}`;
      mount(totalEl,
        h('span', {}, 'Counted', h('div', { class: 'small', style: { fontWeight: 600 } },
          diff === 0 ? 'Matches the expected cash' : `${diff > 0 ? 'Over' : 'Short'} by ${money(Math.abs(diff))}`)),
        h('span', { class: 'v' }, money(t)));
    }
    const m = modal({
      title: 'Count the drawer',
      body: [
        h('p', { class: 'muted' }, `Expected in the drawer: `, h('strong', { style: { color: 'var(--ink)' } }, money(expected))),
        h('div', { class: 'grid-3' }, dens.map((d) =>
          h('label', { class: 'field' }, h('span', {}, `${amount(d * 100).replace(/\.00$/, '')} ×`),
            h('input', { inputmode: 'numeric', placeholder: '0', oninput: (e) => { counts.set(d, e.target.value.replace(/\D/g, '')); direct.value = ''; update(); } })))),
        direct,
        totalEl,
      ],
      footer: [
        h('button', { onclick: () => m.close() }, 'Cancel'),
        h('button', { class: 'primary', onclick: () => { result = total(); m.close(); } }, 'Use this count'),
      ],
      onClose: () => resolve(result),
    });
    update();
  });
}

export default function shiftsView(root) {
  const body = h('div', {});
  const history = h('div', { class: 'card table-wrap' });
  mount(root, h('div', { class: 'page' },
    pageHead('Cash drawer', 'Shifts, float, cash in and out, and the end-of-shift count'),
    body,
    can('manager') && [h('h3', { style: { margin: '28px 0 12px' } }, 'Past shifts'), history],
  ));

  async function load() {
    try {
      const shift = await api('GET', '/api/shifts/current');
      renderCurrent(shift);
      if (can('manager')) renderHistory(await api('GET', '/api/shifts'));
    } catch (e) {
      showError(e);
    }
  }

  function renderCurrent(s) {
    if (!s) {
      mount(body, h('div', { class: 'card' },
        emptyState('cash', 'No shift is open. Open one with the cash you’re starting with, so the drawer can be balanced at the end.',
          btn('Open shift', 'plus', { class: 'primary big', onclick: async () => { if (await openShiftDialog()) load(); } }))));
      return;
    }
    const c = s.cash;
    const row = (label, cents, sign = '') => h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, `${sign}${amount(cents)}`));
    mount(body,
      h('div', { class: 'hero' },
        h('div', { class: 'card hero-figure' },
          h('div', { class: 'label' }, 'Cash that should be in the drawer'),
          h('div', { class: 'value' }, fig(c.expected_cents)),
          h('div', { class: 'meta' },
            h('span', {}, 'Opened ', h('b', {}, timeFmt(s.opened_at)), ` by ${s.opened_by_name}`),
            h('span', {}, h('b', {}, s.orders), ' paid orders'),
            h('span', {}, h('b', {}, money(s.total_sales_cents)), ' taken'),
          ),
          h('div', { class: 'row', style: { marginTop: '10px' } },
            btn('Cash in', 'arrowDown', { onclick: () => cashMove('in') }),
            btn('Cash out', 'arrowUp', { onclick: () => cashMove('out') }),
            btn('Print X report', 'printer', { class: 'ghost', onclick: () => printHtml(shiftReportHtml(s, { interim: true })) }),
            h('span', { class: 'spacer' }),
            btn('Close shift', 'lock', { class: 'primary', onclick: () => closeShift(s) }),
          ),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Drawer breakdown')),
          h('table', { class: 'data pl-table' }, h('tbody', {},
            row('Opening float', c.float_cents),
            row('Cash sales', c.sales_cents, '+'),
            c.tips_cents > 0 && row('Cash tips (for staff)', c.tips_cents, '+'),
            c.repayments_cents > 0 && row('Credit repayments in cash', c.repayments_cents, '+'),
            c.in_cents > 0 && row('Cash in', c.in_cents, '+'),
            c.out_cents > 0 && row('Cash out, refunds & paid expenses', c.out_cents, '−'),
            h('tr', { class: 'total' }, h('td', {}, 'Expected'), h('td', { class: 'num' }, amount(c.expected_cents))),
          )),
        ),
      ),
      h('div', { class: 'report-grid' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Takings this shift')),
          s.payments.length
            ? h('table', { class: 'data' }, h('tbody', {}, s.payments.map((p) =>
                h('tr', {}, h('td', {}, methodLabel(p.method)), h('td', { class: 'num muted' }, `${p.count}×`), h('td', { class: 'num' }, amount(p.amount_cents))))))
            : h('div', { class: 'empty' }, 'No payments yet this shift.'),
        ),
        s.tips_cents > 0 && h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h3', {}, 'Tips to share out'), h('div', { class: 'sub' }, `${money(s.tips_cents)} this shift${c.tips_cents ? ` · ${money(c.tips_cents)} of it is cash in the drawer` : ''}`))),
          h('table', { class: 'data' }, h('tbody', {}, s.tips_by_staff.map((t) =>
            h('tr', {}, h('td', {}, t.name || '—'), h('td', { class: 'num muted' }, `${t.count}×`), h('td', { class: 'num strong' }, amount(t.tip_cents)))))),
          h('div', { class: 'card-pad small muted', style: { paddingTop: '8px' } }, 'Pay tips out with Cash out (reason “Tips”) so the drawer still balances.'),
        ),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('h3', {}, 'Cash in & out')),
          s.movements.length
            ? h('table', { class: 'data' }, h('tbody', {}, s.movements.map((mv) =>
                h('tr', {},
                  h('td', {}, timeFmt(mv.created_at)),
                  h('td', {}, mv.reason, h('div', { class: 'small muted' }, mv.user_name, mv.approved_by_name && mv.approved_by_name !== mv.user_name ? `, approved by ${mv.approved_by_name}` : '')),
                  h('td', { class: `num strong ${mv.type === 'in' ? 'ok-text' : 'bad-text'}` }, `${mv.type === 'in' ? '+' : '−'}${amount(mv.amount_cents)}`)))))
            : h('div', { class: 'empty' }, 'Nothing added or taken out.'),
        ),
      ),
    );
  }

  async function cashMove(type) {
    const r = await formModal({
      title: type === 'in' ? 'Put cash into the drawer' : 'Take cash out of the drawer',
      size: 'narrow',
      fields: [
        { name: 'amount_cents', label: 'Amount', type: 'money', required: true },
        { name: 'reason', label: 'Reason', required: true, placeholder: type === 'in' ? 'e.g. extra change from the bank' : 'e.g. banked midday takings' },
      ],
      extraBody: type === 'out' ? [h('p', { class: 'muted small', style: { margin: 0 } }, 'Taking cash out needs a manager. To pay a bill from the drawer, record it under Expenses instead.')] : [],
      submitLabel: type === 'in' ? 'Add cash' : 'Take out cash',
      onSubmit: (v) => withApproval('POST', '/api/shifts/cash', { ...v, type }),
    });
    if (r) {
      toast(type === 'in' ? 'Cash added' : 'Cash taken out', 'ok');
      renderCurrent(r);
    }
  }

  async function closeShift(s) {
    const counted = await countDialog(s.cash.expected_cents);
    if (counted === null) return;
    const r = await formModal({
      title: 'Close shift',
      size: 'narrow',
      fields: [{ name: 'note', label: 'Note (optional)', placeholder: 'e.g. explain any difference' }],
      extraBody: [h('div', { class: 'stack', style: { gap: '4px' } },
        h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Expected'), h('span', { class: 'spacer' }), h('strong', {}, money(s.cash.expected_cents))),
        h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Counted'), h('span', { class: 'spacer' }), h('strong', {}, money(counted))),
        h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Difference'), h('span', { class: 'spacer' }),
          h('strong', { class: counted - s.cash.expected_cents < 0 ? 'bad-text' : 'ok-text' }, money(counted - s.cash.expected_cents))),
      )],
      submitLabel: 'Close shift',
      onSubmit: (v) => withApproval('POST', '/api/shifts/close', { counted_cents: counted, note: v.note }),
    });
    if (r) {
      toast('Shift closed', 'ok');
      printHtml(shiftReportHtml(r));
      load();
    }
  }

  function renderHistory(rows) {
    mount(history, rows.length
      ? h('table', { class: 'data' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Shift'), h('th', {}, 'Opened'), h('th', {}, 'Closed'), h('th', { class: 'num' }, 'Takings'),
            h('th', { class: 'num' }, 'Expected cash'), h('th', { class: 'num' }, 'Counted'), h('th', { class: 'num' }, 'Difference'))),
          h('tbody', {}, rows.map((s) =>
            h('tr', { class: 'clickable', onclick: () => showShift(s.id) },
              h('td', {}, `#${s.id}`, s.status === 'open' && [' ', h('span', { class: 'badge ok' }, 'open')]),
              h('td', {}, dateTimeFmt(s.opened_at), h('div', { class: 'small muted' }, s.opened_by_name)),
              h('td', {}, s.closed_at ? [dateTimeFmt(s.closed_at), h('div', { class: 'small muted' }, s.closed_by_name)] : '—'),
              h('td', { class: 'num' }, amount(s.sales_cents)),
              h('td', { class: 'num' }, s.expected_cents == null ? '—' : amount(s.expected_cents)),
              h('td', { class: 'num' }, s.counted_cents == null ? '—' : amount(s.counted_cents)),
              h('td', { class: `num strong ${s.variance_cents < 0 ? 'bad-text' : s.variance_cents > 0 ? 'ok-text' : ''}` },
                s.variance_cents == null ? '—' : `${s.variance_cents > 0 ? '+' : ''}${amount(s.variance_cents)}`),
            ))),
        )
      : h('div', { class: 'empty' }, 'No shifts yet.'));
  }

  async function showShift(id) {
    try {
      const s = await api('GET', `/api/shifts/${id}`);
      modal({
        title: `Shift #${s.id}`,
        size: 'wide',
        body: [
          h('div', { class: 'stats', style: { marginBottom: 0 } },
            h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Takings'), h('div', { class: 'value' }, money(s.total_sales_cents))),
            h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Expected cash'), h('div', { class: 'value' }, money(s.expected_cents ?? s.cash.expected_cents))),
            h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Counted'), h('div', { class: 'value' }, s.counted_cents == null ? '—' : money(s.counted_cents))),
            h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Difference'),
              h('div', { class: `value ${s.variance_cents < 0 ? 'bad-text' : ''}` }, s.variance_cents == null ? '—' : money(s.variance_cents))),
          ),
          s.note && h('p', { class: 'muted' }, `Note: ${s.note}`),
          h('div', { class: 'card' }, h('table', { class: 'data' }, h('tbody', {},
            s.payments.map((p) => h('tr', {}, h('td', {}, methodLabel(p.method)), h('td', { class: 'num muted' }, `${p.count}×`), h('td', { class: 'num' }, amount(p.amount_cents)))),
            s.movements.map((mv) => h('tr', {}, h('td', {}, `${mv.type === 'in' ? 'Cash in' : 'Cash out'}: ${mv.reason}`), h('td', { class: 'num muted' }, timeFmt(mv.created_at)),
              h('td', { class: 'num' }, `${mv.type === 'in' ? '+' : '−'}${amount(mv.amount_cents)}`))),
          ))),
        ],
        footer: [btn('Print report', 'printer', { onclick: () => printHtml(shiftReportHtml(s)) })],
      });
    } catch (e) {
      showError(e);
    }
  }

  load();
  return null;
}

export { centsToInput };
