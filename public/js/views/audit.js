// Audit log: who voided, discounted, refunded, re-priced or opened the drawer — and who approved it.
import { api } from '../api.js';
import { h, mount, money, amount, showError, icon, pageHead, emptyState, todayStr, debounce, searchBox, avatarColor, skeleton } from '../ui.js';
import { showOrderDetail } from './orders.js';

const SEVERITY = {
  warning: { icon: 'alert', label: 'Needs a look' },
  notice: { icon: 'eye', label: 'Worth knowing' },
  info: { icon: 'check', label: 'Routine' },
};

const GROUPS = [
  ['', 'Everything'],
  ['order', 'Bills'],
  ['cash', 'Cash & drawer'],
  ['menu', 'Menu & deals'],
  ['stock', 'Stock'],
  ['access', 'Logins & PINs'],
  ['admin', 'Staff & settings'],
];

const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';

const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return todayStr(d);
};

export default function auditView(root) {
  const f = { from: todayStr(), to: todayStr(), severity: '', group: '', user_id: '', q: '' };
  const tilesEl = h('div', {});
  const filtersEl = h('div', {});
  const listEl = h('div', {}, skeleton([[1, 420]], { cols: '1fr' }));
  const sideEl = h('div', { class: 'stack', style: { gap: '16px' } });
  let staff = [];

  mount(root, h('div', { class: 'page wide' },
    pageHead('Audit log', 'Every void, discount, refund, price change and drawer movement — who did it, and who approved it'),
    tilesEl,
    filtersEl,
    h('div', { class: 'audit-layout' }, listEl, sideEl),
  ));

  function renderFilters() {
    const preset = (label, from, to) => {
      const on = f.from === from && f.to === to;
      return h('button', { class: on ? 'on' : '', onclick: () => { f.from = from; f.to = to; renderFilters(); load(); } }, label);
    };
    mount(filtersEl, h('div', { class: 'audit-filters' },
      h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' } },
        h('div', { class: 'seg' },
          preset('Today', todayStr(), todayStr()),
          preset('Yesterday', daysAgo(1), daysAgo(1)),
          preset('7 days', daysAgo(6), todayStr()),
          preset('30 days', daysAgo(29), todayStr())),
        h('input', { type: 'date', value: f.from, class: 'date-in', onchange: (e) => { f.from = e.target.value; if (f.to < f.from) f.to = f.from; renderFilters(); load(); } }),
        h('span', { class: 'muted' }, 'to'),
        h('input', { type: 'date', value: f.to, class: 'date-in', onchange: (e) => { f.to = e.target.value; renderFilters(); load(); } }),
        h('span', { class: 'spacer' }),
        h('div', { class: 'seg' },
          [['', 'All'], ['notice', 'Important'], ['warning', 'Warnings']].map(([k, l]) =>
            h('button', { class: f.severity === k ? 'on' : '', onclick: () => { f.severity = k; renderFilters(); load(); } },
              k === 'warning' && h('i', { class: 'sev-dot warning' }), l))),
      ),
      h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap', marginTop: '10px' } },
        h('div', { class: 'chip-pick plain' }, GROUPS.map(([k, l]) =>
          h('button', { class: f.group === k ? 'on' : '', onclick: () => { f.group = k; renderFilters(); load(); } }, l))),
        h('span', { class: 'spacer' }),
        h('select', { class: 'staff-in', onchange: (e) => { f.user_id = e.target.value; load(); } },
          h('option', { value: '' }, 'All staff'),
          staff.map((u) => h('option', { value: u.id, selected: String(u.id) === String(f.user_id) }, `${u.name}${u.active ? '' : ' (inactive)'}`))),
        h('div', { style: { width: '260px', maxWidth: '100%' } },
          searchBox({ placeholder: 'Search, or #bill number', value: f.q, oninput: debounce((e) => { f.q = e.target.value; load(); }, 300) })),
      ),
    ));
  }

  function tile(label, n, cents, { tone = '', iconName, sub, suffix = '' } = {}) {
    return h('div', { class: `card audit-tile${n > 0 && tone ? ` ${tone}` : ''}` },
      h('div', { class: 'top' }, icon(iconName, 16), label),
      h('div', { class: 'n' }, n),
      h('div', { class: 'sub' }, cents ? `${money(cents)}${suffix ? ` ${suffix}` : ''}` : sub || '—'));
  }

  function renderTiles(s) {
    mount(tilesEl, h('div', { class: 'audit-tiles' },
      tile('Voids', s.voids.n, s.voids.amount_cents, { tone: 'warn', iconName: 'trash' }),
      tile('Refunds', s.refunds.n, s.refunds.amount_cents, { tone: 'warn', iconName: 'arrowUp' }),
      tile('Discounts', s.discounts.n, s.discounts.amount_cents, { tone: 'note', iconName: 'percent', sub: 'incl. service removed' }),
      tile('Payments', s.removed_payments.n, s.removed_payments.amount_cents, { tone: 'warn', iconName: 'x', sub: 'removed', suffix: 'removed' }),
      tile('Cash out', s.cash_out.n, s.cash_out.amount_cents, { tone: 'note', iconName: 'cash' }),
      tile('Price changes', s.price_changes.n, null, { tone: 'note', iconName: 'tag', sub: 'menu items' }),
      tile('Wrong PINs', s.failed_pins.n, null, { tone: 'warn', iconName: 'lock', sub: 'logins & approvals' }),
      tile('Approvals', s.overrides, null, { iconName: 'shield', sub: 'by manager PIN' }),
    ));
  }

  function entry(e) {
    const sev = SEVERITY[e.severity] || SEVERITY.info;
    const time = e.created_at.slice(11, 16);
    return h('div', { class: `audit-entry ${e.severity}` },
      h('div', { class: 'time' }, time),
      h('div', { class: 'sev', title: sev.label }, icon(sev.icon, 14)),
      h('div', { class: 'what' },
        h('div', { class: 'head' },
          h('b', {}, e.label),
          e.order_id && h('button', { class: 'link-btn', onclick: () => showOrderDetail(e.order_id, load) }, `#${e.order_id}`)),
        h('div', { class: 'summary' }, e.summary),
        h('div', { class: 'people' },
          e.user_name && h('span', { class: 'who' }, h('span', { class: 'av', style: { '--av': avatarColor(e.user_name) } }, initials(e.user_name)), e.user_name),
          e.approved_by_name && h('span', { class: 'approved' }, icon('shield', 12), `approved by ${e.approved_by_name}`),
          e.device && h('span', { class: 'device' }, e.device)),
      ),
      h('div', { class: 'amt' }, e.amount_cents != null && e.amount_cents !== 0 ? amount(e.amount_cents) : ''),
    );
  }

  function renderList(d) {
    if (!d.rows.length) {
      mount(listEl, h('div', { class: 'card' }, emptyState('shield', f.q || f.group || f.severity || f.user_id
        ? 'Nothing matches these filters.'
        : 'Nothing recorded for these dates yet.')));
      return;
    }
    // Group by day, newest first.
    const days = new Map();
    for (const e of d.rows) {
      const day = e.created_at.slice(0, 10);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(e);
    }
    mount(listEl, h('div', { class: 'card audit-list' },
      [...days].map(([day, rows]) => [
        h('div', { class: 'audit-day' },
          h('span', {}, new Date(`${day}T12:00`).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })),
          h('span', { class: 'muted' }, `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`)),
        rows.map(entry),
      ]),
      d.truncated && h('div', { class: 'card-pad small muted' }, 'Showing the latest 1,000 entries. Narrow the dates or filters to see older ones.'),
    ));
  }

  function renderSide(d) {
    mount(sideEl,
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', {}, h('h3', {}, 'By staff member'), h('div', { class: 'sub' }, 'Important entries only. One void is normal; a pattern is worth a conversation.'))),
        d.byStaff.length
          ? h('div', { class: 'staff-rank' }, d.byStaff.map((s) =>
              h('button', { class: String(f.user_id) === String(s.id) ? 'on' : '', onclick: () => { f.user_id = String(f.user_id) === String(s.id) ? '' : String(s.id); renderFilters(); load(); } },
                h('span', { class: 'av', style: { '--av': avatarColor(s.name) } }, initials(s.name)),
                h('span', { class: 'nm' }, s.name, h('small', {}, `${s.n} entr${s.n === 1 ? 'y' : 'ies'}${s.voided_cents ? ` · ${money(s.voided_cents)} voided/refunded` : ''}`)),
                s.warnings > 0 && h('span', { class: 'badge danger' }, s.warnings))))
          : h('div', { class: 'empty' }, 'Nothing important in this period.'),
      ),
      h('div', { class: 'card card-pad stack', style: { gap: '8px' } },
        h('h3', {}, 'What gets recorded'),
        h('p', { class: 'small muted', style: { margin: 0 } }, 'Logins and wrong PINs · items removed or voided · discounts and removed service charges · payments removed · voids and refunds · bills printed and receipts reprinted · cash in, cash out and shift counts · price, menu and deal changes · stock write-offs and counts · staff and settings changes.'),
        h('p', { class: 'small muted', style: { margin: 0 } }, 'Entries can’t be edited or deleted, by anyone.'),
      ),
    );
  }

  async function load() {
    try {
      const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
      const d = await api('GET', `/api/audit?${params}`);
      if (!staff.length && d.staff) {
        staff = d.staff;
        renderFilters();
      }
      renderTiles(d.summary);
      renderList(d);
      renderSide(d);
    } catch (e) {
      showError(e);
    }
  }

  renderFilters();
  load();
}

