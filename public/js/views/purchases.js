// Purchases: purchase orders (draft → ordered → received) and suppliers.
import { api } from '../api.js';
import { store } from '../store.js';
import {
  h, mount, money, amount, modal, formModal, toast, showError, icon, pageHead, emptyState, btn,
  dateTimeFmt, qtyFmt, parseMoney, centsToInput, confirmDialog,
} from '../ui.js';
import { printHtml, purchaseOrderHtml } from '../print.js';

const STATUS = { draft: ['Draft', ''], ordered: ['Ordered', 'info'], received: ['Received', 'ok'], cancelled: ['Cancelled', 'danger'] };

export default function purchasesView(root) {
  let tab = 'orders';
  let filter = '';
  const tabsEl = h('div', { class: 'tabs' });
  const body = h('div', {});
  const actions = h('div', { class: 'row' });
  mount(root, h('div', { class: 'page' },
    pageHead('Purchases', 'Order stock from suppliers. Receiving an order adds it to stock and updates costs.', actions),
    tabsEl, body,
  ));

  function renderTabs() {
    mount(tabsEl, [['orders', 'Purchase orders'], ['suppliers', 'Suppliers']].map(([k, l]) =>
      h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; load(); } }, l)));
    mount(actions, tab === 'orders'
      ? [btn('From low stock', 'alert', { onclick: () => editPO(null, { fromLow: true }) }), btn('New purchase', 'plus', { class: 'primary', onclick: () => editPO() })]
      : btn('New supplier', 'plus', { class: 'primary', onclick: () => editSupplier() }));
  }

  async function load() {
    renderTabs();
    try {
      if (tab === 'orders') renderOrders(await api('GET', `/api/purchases${filter ? `?status=${filter}` : ''}`));
      else renderSuppliers(await api('GET', '/api/suppliers'));
    } catch (e) {
      showError(e);
    }
  }

  function renderOrders(rows) {
    mount(body,
      h('div', { class: 'toolbar' },
        h('div', { class: 'seg' }, [['', 'All'], ['draft', 'Drafts'], ['ordered', 'Ordered'], ['received', 'Received']].map(([k, l]) =>
          h('button', { class: filter === k ? 'on' : '', onclick: () => { filter = k; load(); } }, l))),
      ),
      h('div', { class: 'card table-wrap' }, rows.length
        ? h('table', { class: 'data' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Purchase'), h('th', {}, 'Supplier'), h('th', {}, 'Status'), h('th', {}, 'Created'), h('th', {}, 'Received'), h('th', { class: 'num' }, 'Total'), h('th', {}, 'Paid'))),
            h('tbody', {}, rows.map((p) =>
              h('tr', { class: 'clickable', onclick: () => showPO(p.id) },
                h('td', {}, h('strong', {}, `#${p.id}`), p.reference && h('div', { class: 'small muted' }, p.reference)),
                h('td', {}, p.supplier_name || '—'),
                h('td', {}, h('span', { class: `badge ${STATUS[p.status][1]}` }, STATUS[p.status][0])),
                h('td', {}, dateTimeFmt(p.created_at)),
                h('td', {}, p.received_at ? dateTimeFmt(p.received_at) : '—'),
                h('td', { class: 'num strong' }, amount(p.total_cents)),
                h('td', {}, p.status === 'received' ? h('span', { class: `badge ${p.paid ? 'ok' : 'warn'}` }, p.paid ? 'Paid' : 'Unpaid') : ''),
              ))))
        : emptyState('truck', 'No purchases yet. Create one, or start from the items that are running low.')),
    );
  }

  function renderSuppliers(rows) {
    mount(body, h('div', { class: 'card table-wrap' }, rows.length
      ? h('table', { class: 'data' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Supplier'), h('th', {}, 'Phone'), h('th', {}, 'Email'), h('th', { class: 'num' }, 'Orders'), h('th', { class: 'num' }, 'Unpaid'))),
          h('tbody', {}, rows.map((s) =>
            h('tr', { class: `clickable${s.active ? '' : ' inactive'}`, onclick: () => editSupplier(s) },
              h('td', {}, h('strong', {}, s.name), s.note && h('div', { class: 'small muted' }, s.note)),
              h('td', {}, s.phone || ''),
              h('td', {}, s.email || ''),
              h('td', { class: 'num' }, s.orders),
              h('td', { class: `num ${s.unpaid_cents ? 'bad-text strong' : ''}` }, amount(s.unpaid_cents)),
            ))))
      : emptyState('users', 'No suppliers yet.')));
  }

  async function editSupplier(s) {
    const r = await formModal({
      title: s ? `Edit ${s.name}` : 'New supplier',
      fields: [
        { name: 'name', label: 'Name', required: true, value: s?.name },
        [{ name: 'phone', label: 'Phone', value: s?.phone }, { name: 'email', label: 'Email', value: s?.email }],
        { name: 'note', label: 'Note', type: 'textarea', value: s?.note, placeholder: 'What they supply, delivery days, payment terms…' },
        s && { name: 'active', label: 'Active', type: 'checkbox', value: s.active },
      ].filter(Boolean),
      onSubmit: (v) => (s ? api('PATCH', `/api/suppliers/${s.id}`, v) : api('POST', '/api/suppliers', v)),
    });
    if (r) load();
  }

  async function editPO(po, { fromLow = false } = {}) {
    let stock;
    let suppliers;
    try {
      [stock, suppliers] = await Promise.all([api('GET', '/api/stock'), api('GET', '/api/suppliers')]);
    } catch (e) {
      return showError(e);
    }
    stock = stock.filter((s) => s.active);
    let lines = po
      ? po.items.map((l) => ({ stock_item_id: l.stock_item_id, qty: l.qty, cost: centsToInput(l.unit_cost_cents) }))
      : fromLow
        ? stock.filter((s) => s.state !== 'ok').map((s) => ({
            stock_item_id: s.id,
            qty: Math.max(1, Math.ceil((s.reorder_level * 2 - s.qty) * 100) / 100),
            cost: centsToInput(s.cost_cents),
          }))
        : [];
    if (fromLow && !lines.length) return toast('Nothing is running low right now');
    const box = h('div', { class: 'stack', style: { gap: '8px' } });
    const totalEl = h('div', { class: 'row strong' });

    function renderLines() {
      mount(box,
        lines.length === 0 && h('p', { class: 'muted' }, 'Add the items you’re ordering.'),
        lines.map((l, i) => {
          const s = stock.find((x) => x.id === l.stock_item_id);
          return h('div', { class: 'row nowrap' },
            h('select', { style: { flex: 2 }, onchange: (e) => { l.stock_item_id = Number(e.target.value); const st = stock.find((x) => x.id === l.stock_item_id); l.cost = centsToInput(st?.cost_cents || 0); renderLines(); } },
              stock.map((x) => h('option', { value: x.id, selected: x.id === l.stock_item_id }, `${x.name} (${x.unit})`))),
            h('input', { style: { flex: 1, minWidth: '70px' }, inputmode: 'decimal', value: l.qty, placeholder: 'Qty', 'aria-label': 'Quantity', oninput: (e) => { l.qty = e.target.value; updateTotal(); } }),
            h('span', { class: 'small muted', style: { width: '54px' } }, s?.unit || ''),
            h('input', { style: { flex: 1, minWidth: '90px' }, inputmode: 'decimal', value: l.cost, placeholder: 'Unit cost', 'aria-label': 'Unit cost', oninput: (e) => { l.cost = e.target.value; updateTotal(); } }),
            h('button', { type: 'button', class: 'sm ghost icon-only', onclick: () => { lines.splice(i, 1); renderLines(); } }, icon('x', 16)),
          );
        }),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'sm', onclick: () => {
            const unused = stock.find((x) => !lines.some((l) => l.stock_item_id === x.id)) || stock[0];
            if (unused) { lines.push({ stock_item_id: unused.id, qty: 1, cost: centsToInput(unused.cost_cents) }); renderLines(); }
          } }, icon('plus', 16), 'Add item'),
          h('span', { class: 'spacer' }), totalEl),
      );
      updateTotal();
    }
    const total = () => Math.round(lines.reduce((s, l) => s + (Number(l.qty) || 0) * (parseMoney(l.cost) || 0), 0));
    const updateTotal = () => mount(totalEl, `Total ${money(total())}`);
    renderLines();

    const r = await formModal({
      title: po ? `Edit purchase #${po.id}` : 'New purchase',
      size: 'wide',
      fields: [[
        { name: 'supplier_id', label: 'Supplier', type: 'select', value: po?.supplier_id ?? '',
          options: [{ value: '', label: '— Choose —' }, ...suppliers.filter((s) => s.active || s.id === po?.supplier_id).map((s) => ({ value: s.id, label: s.name }))] },
        { name: 'reference', label: 'Supplier invoice / reference', value: po?.reference },
      ]],
      extraBody: [h('div', { class: 'field' }, h('span', {}, `Items (unit cost in ${store.settings.currency})`), box),
        h('label', { class: 'field' }, h('span', {}, 'Note'), h('input', { name: 'po_note', value: po?.note || '' }))],
      submitLabel: po ? 'Save' : 'Save draft',
      onSubmit: (v, m) => {
        const items = lines.map((l) => {
          const qty = Number(l.qty);
          const cost = parseMoney(l.cost || '0');
          if (!(qty > 0)) throw new Error('Every item needs a quantity above 0');
          if (Number.isNaN(cost)) throw new Error('Enter unit costs like 120 or 99.50');
          return { stock_item_id: l.stock_item_id, qty, unit_cost_cents: cost };
        });
        const payload = { ...v, supplier_id: v.supplier_id ? Number(v.supplier_id) : null, note: m.el.querySelector('[name=po_note]').value, items };
        return po ? api('PATCH', `/api/purchases/${po.id}`, payload) : api('POST', '/api/purchases', payload);
      },
    });
    if (r) {
      load();
      showPO(r.id);
    }
  }

  async function showPO(id) {
    let po;
    try {
      po = await api('GET', `/api/purchases/${id}`);
    } catch (e) {
      return showError(e);
    }
    const act = async (fn, msg) => {
      try {
        await fn();
        toast(msg, 'ok');
        m.close();
        load();
      } catch (e) {
        showError(e);
      }
    };
    const editable = ['draft', 'ordered'].includes(po.status);
    const m = modal({
      title: `Purchase #${po.id}`,
      size: 'wide',
      body: [
        h('div', { class: 'row' },
          h('span', { class: `badge ${STATUS[po.status][1]}` }, STATUS[po.status][0]),
          h('strong', {}, po.supplier_name || 'No supplier'),
          po.reference && h('span', { class: 'muted' }, po.reference),
          h('span', { class: 'spacer' }),
          h('span', { class: 'muted small' }, `Created ${dateTimeFmt(po.created_at)} by ${po.created_by_name || ''}`)),
        po.received_at && h('p', { class: 'muted small' }, `Received ${dateTimeFmt(po.received_at)} by ${po.received_by_name || ''}`),
        h('div', { class: 'card table-wrap' }, h('table', { class: 'data' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'num' }, 'Unit cost'), h('th', { class: 'num' }, 'Line total'))),
          h('tbody', {}, po.items.map((l) => h('tr', {},
            h('td', {}, l.name), h('td', { class: 'num' }, `${qtyFmt(l.qty)} ${l.unit}`),
            h('td', { class: 'num' }, amount(l.unit_cost_cents)), h('td', { class: 'num' }, amount(Math.round(l.qty * l.unit_cost_cents)))))),
          h('tfoot', {}, h('tr', {}, h('td', { colspan: 3 }, 'Total'), h('td', { class: 'num' }, money(po.total_cents)))),
        )),
        po.note && h('p', { class: 'muted' }, po.note),
        po.status === 'received' && h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: !!po.paid, onchange: (e) => act(() => api('POST', `/api/purchases/${po.id}/paid`, { paid: e.target.checked }), e.target.checked ? 'Marked as paid' : 'Marked as unpaid') }),
          'The supplier has been paid'),
      ],
      footer: [
        editable && btn('Cancel purchase', 'x', { class: 'danger left', onclick: async () => {
          if (await confirmDialog('Cancel this purchase? Nothing is added to stock.', { okLabel: 'Cancel purchase', danger: true })) {
            act(() => api('POST', `/api/purchases/${po.id}/status`, { status: 'cancelled' }), 'Purchase cancelled');
          }
        } }),
        btn('Print', 'printer', { class: 'ghost', onclick: () => printHtml(purchaseOrderHtml(po)) }),
        editable && btn('Edit', 'edit', { onclick: () => { m.close(); editPO(po); } }),
        po.status === 'draft' && btn('Mark as ordered', 'send', { onclick: () => act(() => api('POST', `/api/purchases/${po.id}/status`, { status: 'ordered' }), 'Marked as ordered') }),
        editable && btn('Receive into stock', 'download', { class: 'ok', onclick: async () => {
          if (await confirmDialog(`Add these ${po.items.length} item(s) to stock now?`, { okLabel: 'Receive' })) {
            act(() => api('POST', `/api/purchases/${po.id}/receive`), 'Received — stock updated');
          }
        } }),
      ],
    });
  }

  load();
}
