// Inventory: stock levels, receiving, waste, stock counts and movement history.
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, money, amount, modal, formModal, toast, showError, dateTimeFmt, qtyFmt, pageHead, btn, icon } from '../ui.js';

const REASON_LABEL = {
  opening: 'Opening stock', restock: 'Received', waste: 'Waste', count: 'Stock count',
  adjustment: 'Adjustment', sale: 'Sale', void_return: 'Void return', purchase: 'Purchase received',
};

export default function inventoryView(root) {
  let rows = [];
  let filter = 'all';
  const table = h('div', { class: 'card table-wrap' });
  const stats = h('div', { class: 'stats' });
  const filterSeg = h('div', { class: 'seg' });

  mount(root,
    h('div', { class: 'page' },
      pageHead('Stock', 'Ingredients and bottled drinks — sales deduct them through each dish’s recipe',
        btn('History', 'clock', { onclick: () => showMovements() }),
        h('a', { class: 'btn', href: '#/purchases' }, icon('truck', 18), 'Purchases'),
        btn('New stock item', 'plus', { class: 'primary', onclick: () => editStock() })),
      h('div', { class: 'toolbar' }, filterSeg),
      stats,
      table,
    ),
  );

  async function load() {
    try {
      rows = await api('GET', '/api/stock');
      render();
    } catch (e) {
      showError(e);
    }
  }

  function render() {
    const active = rows.filter((r) => r.active);
    const low = active.filter((r) => r.state !== 'ok');
    const value = active.reduce((s, r) => s + Math.max(0, r.qty) * r.cost_cents, 0);
    mount(stats,
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Stock items'), h('div', { class: 'value' }, active.length)),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Low or out'), h('div', { class: 'value', style: { color: low.length ? 'var(--danger)' : '' } }, low.length)),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Stock value (at cost)'), h('div', { class: 'value' }, money(Math.round(value)))),
    );
    mount(filterSeg, [['all', 'All'], ['low', `Low / out (${low.length})`], ['hidden', 'Hidden']].map(([k, l]) =>
      h('button', { class: filter === k ? 'on' : '', onclick: () => { filter = k; render(); } }, l)));

    const list = rows.filter((r) => (filter === 'hidden' ? !r.active : r.active && (filter === 'all' || r.state !== 'ok')));
    mount(table, list.length
      ? h('table', { class: 'data' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'Item'), h('th', { class: 'num' }, 'In stock'), h('th', { class: 'num' }, 'Reorder at'),
            h('th', {}, 'Status'), h('th', { class: 'num' }, 'Unit cost'), h('th', { class: 'num' }, 'Value'), h('th', {}, ''))),
          h('tbody', {}, list.map((s) =>
            h('tr', { class: s.active ? '' : 'inactive' },
              h('td', {}, h('strong', {}, s.name), h('div', { class: 'small muted' }, s.used_in ? `Used in ${s.used_in} menu item${s.used_in === 1 ? '' : 's'}` : 'Not linked to any menu item')),
              h('td', { class: 'num', style: { fontWeight: 650 } }, `${qtyFmt(s.qty)} ${s.unit}`),
              h('td', { class: 'num muted' }, `${qtyFmt(s.reorder_level)} ${s.unit}`),
              h('td', {}, h('span', { class: `badge ${s.state === 'out' ? 'danger' : s.state === 'low' ? 'warn' : 'ok'}` }, s.state === 'ok' ? 'OK' : s.state)),
              h('td', { class: 'num' }, amount(s.cost_cents)),
              h('td', { class: 'num' }, amount(Math.round(Math.max(0, s.qty) * s.cost_cents))),
              h('td', { class: 'right', style: { whiteSpace: 'nowrap' } },
                h('button', { class: 'sm ok', onclick: () => adjust(s, 'add') }, 'Receive'),
                ' ',
                h('button', { class: 'sm', onclick: () => adjust(s, 'set') }, 'Adjust'),
                ' ',
                h('button', { class: 'sm ghost', onclick: () => showMovements(s) }, 'History'),
                h('button', { class: 'sm ghost', onclick: () => editStock(s) }, 'Edit'),
              ),
            ))),
        )
      : h('div', { class: 'empty' }, filter === 'low' ? 'Nothing is running low.' : 'No stock items here.'));
  }

  async function editStock(s) {
    const fields = [
      [
        { name: 'name', label: 'Name', required: true, value: s?.name, max: 60 },
        { name: 'unit', label: 'Unit', value: s?.unit || 'pcs', help: 'e.g. pcs, kg, L, bottles', max: 12 },
      ],
      [
        s ? null : { name: 'qty', label: 'Opening quantity', type: 'number', value: 0 },
        { name: 'reorder_level', label: 'Reorder when at or below', type: 'number', value: s?.reorder_level ?? 0 },
      ].filter(Boolean),
      { name: 'cost_cents', label: `Cost per unit (${store.settings.currency})`, type: 'money', value: s?.cost_cents ?? 0, emptyValue: 0 },
    ];
    if (s) fields.push({ name: 'active', label: 'Active (untick to hide)', type: 'checkbox', value: s.active });
    const r = await formModal({
      title: s ? `Edit ${s.name}` : 'New stock item',
      fields,
      onSubmit: (v) => (s ? api('PATCH', `/api/stock/${s.id}`, v) : api('POST', '/api/stock', v)),
    });
    if (r) load();
  }

  async function adjust(s, mode) {
    const r = await formModal({
      title: `${s.name} — now ${qtyFmt(s.qty)} ${s.unit}`,
      size: 'narrow',
      fields: [
        { name: 'mode', label: 'What happened?', type: 'select', value: mode, options: [
          { value: 'add', label: 'Received stock (add)' },
          { value: 'remove', label: 'Waste / spoilage (remove)' },
          { value: 'set', label: 'Stock count (set exact amount)' },
        ] },
        { name: 'qty', label: `Quantity (${s.unit})`, type: 'number', required: true },
        { name: 'cost_cents', label: 'New unit cost (optional, for received stock)', type: 'money' },
        { name: 'note', label: 'Note', placeholder: 'e.g. supplier invoice #, reason' },
      ],
      submitLabel: 'Save',
      onSubmit: (v) => api('POST', `/api/stock/${s.id}/adjust`, v),
    });
    if (r) {
      toast(`${s.name}: now ${qtyFmt(r.qty)} ${s.unit}`, 'ok');
      load();
    }
  }

  async function showMovements(s) {
    try {
      const list = await api('GET', `/api/stock/movements${s ? `?stock_item_id=${s.id}` : '?limit=300'}`);
      modal({
        title: s ? `${s.name} — history` : 'Recent stock movements',
        size: 'wide',
        body: [
          h('div', { class: 'card table-wrap' },
            list.length
              ? h('table', { class: 'data' },
                  h('thead', {}, h('tr', {},
                    h('th', {}, 'When'), !s && h('th', {}, 'Item'), h('th', {}, 'Type'), h('th', { class: 'num' }, 'Change'),
                    h('th', { class: 'num' }, 'After'), h('th', {}, 'By'), h('th', {}, 'Note'))),
                  h('tbody', {}, list.map((m) =>
                    h('tr', {},
                      h('td', {}, dateTimeFmt(m.created_at)),
                      !s && h('td', {}, m.stock_name),
                      h('td', {}, REASON_LABEL[m.reason] || m.reason, m.order_id && h('span', { class: 'muted small' }, ` #${m.order_id}`)),
                      h('td', { class: 'num', style: { color: m.change < 0 ? 'var(--danger)' : 'var(--ok)', fontWeight: 600 } }, `${m.change > 0 ? '+' : ''}${qtyFmt(m.change)}`),
                      h('td', { class: 'num' }, `${qtyFmt(m.qty_after)} ${m.unit}`),
                      h('td', {}, m.user_name || ''),
                      h('td', { class: 'small muted' }, m.note || ''),
                    ))),
                )
              : h('div', { class: 'empty' }, 'No movements yet.'),
          ),
        ],
      });
    } catch (e) {
      showError(e);
    }
  }

  load();
}
