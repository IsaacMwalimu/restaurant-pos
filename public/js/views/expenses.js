// Expenses: running costs, optionally paid from the till drawer.
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, money, amount, formModal, toast, showError, pageHead, emptyState, btn, todayStr, confirmDialog, methodLabel, closeAllModals } from '../ui.js';
import { hbarList } from '../charts.js';

const METHOD_LABEL = (m) => (m === 'bank' ? 'Bank transfer' : methodLabel(m));

export default function expensesView(root) {
  const now = new Date();
  let from = todayStr(new Date(now.getFullYear(), now.getMonth(), 1));
  let to = todayStr();
  let categories = [];
  const list = h('div', { class: 'card table-wrap' });
  const side = h('div', { class: 'card' });
  const totalEl = h('span', {});
  mount(root, h('div', { class: 'page' },
    pageHead('Expenses', 'Rent, wages, gas and other running costs — they count against profit',
      btn('Record expense', 'plus', { class: 'primary', onclick: () => edit() })),
    h('div', { class: 'toolbar' },
      h('label', { class: 'field', style: { width: '170px' } }, h('span', {}, 'From'), h('input', { type: 'date', value: from, onchange: (e) => { from = e.target.value; load(); } })),
      h('label', { class: 'field', style: { width: '170px' } }, h('span', {}, 'To'), h('input', { type: 'date', value: to, onchange: (e) => { to = e.target.value; load(); } })),
      h('span', { class: 'spacer' }),
      h('div', { class: 'stat', style: { padding: 0, textAlign: 'right' } }, h('div', { class: 'label' }, 'Total for the period'), h('div', { class: 'value' }, totalEl)),
    ),
    h('div', { class: 'split', style: { gridTemplateColumns: '1fr 320px' } }, list, side),
  ));

  async function load() {
    try {
      const [rows, cats] = await Promise.all([api('GET', `/api/expenses?from=${from}&to=${to}`), api('GET', '/api/expenses/categories')]);
      categories = cats;
      render(rows);
    } catch (e) {
      showError(e);
    }
  }

  function render(rows) {
    const total = rows.reduce((s, r) => s + r.amount_cents, 0);
    totalEl.textContent = money(total);
    mount(list, rows.length
      ? h('table', { class: 'data' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Category'), h('th', {}, 'Description'), h('th', {}, 'Paid by'), h('th', { class: 'num' }, 'Amount'))),
          h('tbody', {}, rows.map((r) =>
            h('tr', { class: 'clickable', onclick: () => edit(r) },
              h('td', {}, r.expense_date),
              h('td', {}, h('strong', {}, r.category)),
              h('td', {}, r.description || '', r.supplier_name && h('div', { class: 'small muted' }, r.supplier_name)),
              h('td', {}, METHOD_LABEL(r.method), r.shift_id && h('div', { class: 'small muted' }, 'From the till drawer')),
              h('td', { class: 'num strong' }, amount(r.amount_cents)),
            ))))
      : emptyState('wallet', 'No expenses recorded in this period.'));
    const byCat = new Map();
    for (const r of rows) byCat.set(r.category, (byCat.get(r.category) || 0) + r.amount_cents);
    mount(side,
      h('div', { class: 'card-head' }, h('h3', {}, 'By category')),
      byCat.size
        ? hbarList([...byCat].sort((a, b) => b[1] - a[1]).map(([name, v]) => ({ name, value: v, label: amount(v) })), { color: 'var(--chili)' })
        : h('div', { class: 'empty' }, 'Nothing yet.'),
    );
  }

  async function edit(e) {
    let suppliers = [];
    try {
      suppliers = await api('GET', '/api/suppliers');
    } catch {}
    const fromDrawer = !!e?.shift_id;
    const fields = [
      [
        { name: 'expense_date', label: 'Date', type: 'date', value: e?.expense_date || todayStr() },
        { name: 'amount_cents', label: `Amount (${store.settings.currency})`, type: 'money', required: true, value: e?.amount_cents },
      ],
      { name: 'category', label: 'Category', required: true, value: e?.category, suggestions: categories, placeholder: 'e.g. Gas & fuel' },
      { name: 'description', label: 'Description', value: e?.description, placeholder: 'e.g. 13kg gas refill' },
      [
        { name: 'method', label: 'Paid by', type: 'select', value: e?.method || 'cash',
          options: ['cash', 'mobile', 'card', 'bank'].map((m) => ({ value: m, label: METHOD_LABEL(m) })) },
        { name: 'supplier_id', label: 'Supplier (optional)', type: 'select', value: e?.supplier_id ?? '',
          options: [{ value: '', label: '—' }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))] },
      ],
    ];
    if (!e) fields.push({ name: 'from_drawer', label: 'Paid with cash from the till drawer (records cash out on the open shift)', type: 'checkbox', value: false });
    const r = await formModal({
      title: e ? 'Edit expense' : 'Record expense',
      fields,
      extraBody: fromDrawer ? [h('p', { class: 'muted small' }, 'This was paid from the till drawer, so its amount can’t be changed. Delete it and record it again if it’s wrong.')] : [],
      extraFooter: e ? [btn('Delete', 'trash', { class: 'danger left', type: 'button', onclick: async () => {
        if (!(await confirmDialog('Delete this expense?', { okLabel: 'Delete', danger: true }))) return;
        try {
          await api('DELETE', `/api/expenses/${e.id}`);
          toast('Expense deleted');
          closeAllModals();
          load();
        } catch (err) {
          showError(err);
        }
      } })] : [],
      submitLabel: e ? 'Save' : 'Record expense',
      onSubmit: (v) => {
        const body = { ...v, supplier_id: v.supplier_id ? Number(v.supplier_id) : null };
        return e ? api('PATCH', `/api/expenses/${e.id}`, body) : api('POST', '/api/expenses', body);
      },
    });
    if (r) {
      toast(e ? 'Expense saved' : 'Expense recorded', 'ok');
      load();
    }
  }

  load();
}
