// Customers & credit accounts, plus a reusable customer picker.
import { api } from '../api.js';
import { can } from '../store.js';
import { h, mount, money, amount, modal, formModal, toast, showError, dateTimeFmt, methodLabel, debounce, pageHead, searchBox, btn, icon } from '../ui.js';
import { showOrderDetail } from './orders.js';
import { openShiftDialog } from './shifts.js';

const KIND_LABEL = { charge: 'Charged', repayment: 'Payment', reversal: 'Reversal', adjustment: 'Adjustment' };

function customerFields(c = {}) {
  const fields = [
    { name: 'name', label: 'Name', required: true, value: c.name, max: 80 },
    { name: 'phone', label: 'Phone', value: c.phone, max: 30 },
  ];
  if (can('manager')) {
    fields.push({ name: 'credit_limit_cents', label: 'Credit limit', type: 'money', value: c.credit_limit_cents ?? 0, emptyValue: 0,
      help: '0 means this customer cannot buy on account.' });
  }
  fields.push({ name: 'note', label: 'Note', type: 'textarea', value: c.note });
  if (c.id && can('manager')) fields.push({ name: 'active', label: 'Active', type: 'checkbox', value: c.active ?? 1 });
  return fields;
}

export function newCustomer() {
  return formModal({
    title: 'New customer',
    fields: customerFields(),
    onSubmit: (v) => api('POST', '/api/customers', v),
  });
}

/** Opens a search dialog and resolves the chosen customer (or null). */
export function pickCustomer({ creditOnly = false } = {}) {
  return new Promise((resolve) => {
    let picked = null;
    const results = h('div', { class: 'pick-list' });
    const search = h('input', { type: 'search', placeholder: 'Search name or phone…', oninput: debounce(() => load(), 200) });
    const m = modal({
      title: creditOnly ? 'Charge to which customer?' : 'Choose customer',
      body: [search, results],
      footer: [
        h('button', { class: 'left', onclick: async () => {
          const c = await newCustomer();
          if (c) choose(c);
        } }, icon('plus', 18), 'New customer'),
        h('button', { onclick: () => m.close() }, 'Cancel'),
      ],
      onClose: () => resolve(picked),
    });
    function choose(c) {
      picked = c;
      m.close();
    }
    async function load() {
      try {
        const rows = await api('GET', `/api/customers?q=${encodeURIComponent(search.value.trim())}`);
        mount(results, rows.length
          ? rows.map((c) =>
              h('div', { class: 'opt', onclick: () => choose(c) },
                h('div', { style: { flex: 1 } }, h('strong', {}, c.name), c.phone && h('div', { class: 'small muted' }, c.phone)),
                creditOnly && c.credit_limit_cents <= 0 && h('span', { class: 'badge' }, 'No credit'),
                c.balance_cents > 0 && h('span', { class: 'small', style: { color: 'var(--danger)' } }, `owes ${amount(c.balance_cents)}`),
              ))
          : h('div', { class: 'empty' }, 'No customers found.'));
      } catch (e) {
        showError(e);
      }
    }
    load();
  });
}

async function showCustomer(id, onChange) {
  let c;
  try {
    c = await api('GET', `/api/customers/${id}`);
  } catch (e) {
    return showError(e);
  }
  const m = modal({
    title: c.name,
    size: 'wide',
    body: [
      h('div', { class: 'stats', style: { marginBottom: 0 } },
        h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Owes'), h('div', { class: 'value', style: { color: c.balance_cents > 0 ? 'var(--danger)' : '' } }, money(c.balance_cents))),
        h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Credit limit'), h('div', { class: 'value' }, c.credit_limit_cents ? money(c.credit_limit_cents) : 'No credit')),
        h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Phone'), h('div', { class: 'value', style: { fontSize: '1.1rem' } }, c.phone || '—')),
      ),
      c.note && h('p', { class: 'muted', style: { margin: 0 } }, c.note),
      h('div', { class: 'card table-wrap' },
        c.transactions.length
          ? h('table', { class: 'data' },
              h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Type'), h('th', {}, 'Details'), h('th', {}, 'By'), h('th', { class: 'num' }, 'Amount'))),
              h('tbody', {}, c.transactions.map((t) =>
                h('tr', { class: t.order_id ? 'clickable' : '', onclick: t.order_id ? () => showOrderDetail(t.order_id) : null },
                  h('td', {}, dateTimeFmt(t.created_at)),
                  h('td', {}, KIND_LABEL[t.kind] || t.kind),
                  h('td', {}, [t.order_id && `Order #${t.order_id}`, t.method && methodLabel(t.method), t.reference, t.note].filter(Boolean).join(' · ')),
                  h('td', {}, t.user_name || ''),
                  h('td', { class: 'num', style: { color: t.amount_cents < 0 ? 'var(--ok)' : '' } }, amount(t.amount_cents)),
                ))),
            )
          : h('div', { class: 'empty' }, 'No account activity yet.'),
      ),
    ],
    footer: [
      can('manager') && h('button', { class: 'left', onclick: () => edit() }, 'Edit'),
      c.balance_cents > 0 && h('button', { class: 'ok', onclick: () => repay() }, 'Record payment'),
      h('button', { class: 'primary', onclick: () => m.close() }, 'Close'),
    ],
  });

  async function edit() {
    const r = await formModal({
      title: `Edit ${c.name}`,
      fields: customerFields(c),
      onSubmit: (v) => api('PATCH', `/api/customers/${c.id}`, v),
    });
    if (r) {
      m.close();
      onChange?.();
      showCustomer(id, onChange);
    }
  }

  async function repay() {
    const r = await formModal({
      title: `Payment from ${c.name}`,
      size: 'narrow',
      fields: [
        { name: 'amount_cents', label: `Amount (owes ${money(c.balance_cents)})`, type: 'money', required: true, value: c.balance_cents },
        { name: 'method', label: 'Paid by', type: 'select', value: 'cash',
          options: ['cash', 'mobile', 'card'].map((k) => ({ value: k, label: methodLabel(k) })) },
        { name: 'reference', label: 'Reference / transaction code', help: `Required for ${methodLabel('mobile')}.` },
      ],
      submitLabel: 'Record payment',
      onSubmit: async (v) => {
        try {
          return await api('POST', `/api/customers/${c.id}/repay`, v);
        } catch (e) {
          if (e.code !== 'NO_SHIFT') throw e;
          if (!(await openShiftDialog('Cash is counted against a shift, so one needs to be open first.'))) throw e;
          return api('POST', `/api/customers/${c.id}/repay`, v);
        }
      },
    });
    if (r) {
      toast(`Payment recorded. Now owes ${money(r.balance_cents)}`, 'ok');
      m.close();
      onChange?.();
      showCustomer(id, onChange);
    }
  }
}

export default function customersView(root) {
  const list = h('div', { class: 'card table-wrap' });
  const totalEl = h('span', { class: 'muted' });
  let query = '';
  let showInactive = false;

  mount(root,
    h('div', { class: 'page' },
      pageHead('Customers', totalEl,
        btn('New customer', 'plus', { class: 'primary', onclick: async () => { if (await newCustomer()) load(); } })),
      h('div', { class: 'toolbar', style: { alignItems: 'center' } },
        h('div', { style: { width: '360px', maxWidth: '100%' } }, searchBox({ placeholder: 'Search name or phone', oninput: debounce((e) => { query = e.target.value.trim(); load(); }, 250) })),
        can('manager') && h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { showInactive = e.target.checked; load(); } }), 'Show inactive'),
      ),
      list,
    ),
  );

  async function load() {
    try {
      const rows = await api('GET', `/api/customers?q=${encodeURIComponent(query)}${showInactive ? '&all=1' : ''}`);
      const owed = rows.reduce((s, r) => s + Math.max(0, r.balance_cents), 0);
      totalEl.textContent = `${rows.length} customers · ${money(owed)} owed`;
      mount(list, rows.length
        ? h('table', { class: 'data' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Phone'), h('th', { class: 'num' }, 'Credit limit'), h('th', { class: 'num' }, 'Owes'))),
            h('tbody', {}, rows.map((c) =>
              h('tr', { class: `clickable${c.active ? '' : ' inactive'}`, onclick: () => showCustomer(c.id, load) },
                h('td', {}, h('strong', {}, c.name), !c.active && ' (inactive)'),
                h('td', {}, c.phone || ''),
                h('td', { class: 'num' }, c.credit_limit_cents ? amount(c.credit_limit_cents) : h('span', { class: 'faint' }, 'No credit')),
                h('td', { class: 'num', style: { color: c.balance_cents > 0 ? 'var(--danger)' : '', fontWeight: 600 } }, amount(c.balance_cents)),
              ))),
          )
        : h('div', { class: 'empty' }, query ? 'No customers match.' : 'No customers yet.'));
    } catch (e) {
      showError(e);
    }
  }

  load();
}
