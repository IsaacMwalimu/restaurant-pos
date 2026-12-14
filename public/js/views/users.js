// Staff accounts (admin only).
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, formModal, toast, showError, dateTimeFmt, pageHead, btn } from '../ui.js';

const ROLE_HELP = {
  cashier: 'Take orders and payments. Needs a manager PIN for voids and discounts.',
  manager: 'Everything a cashier can do, plus voids, discounts, menu, inventory, tables and reports.',
  admin: 'Full access, including staff accounts and business settings.',
};

export default function usersView(root) {
  const list = h('div', { class: 'card table-wrap' });

  mount(root,
    h('div', { class: 'page' },
      pageHead('Staff', 'Who can log in, and what each person is allowed to do',
        btn('Add staff', 'plus', { class: 'primary', onclick: () => edit() })),
      list,
      h('div', { class: 'card card-pad', style: { marginTop: '16px' } },
        h('h3', {}, 'Roles'),
        Object.entries(ROLE_HELP).map(([r, t]) => h('p', { style: { margin: '6px 0' } }, h('strong', { style: { textTransform: 'capitalize' } }, r), ' — ', h('span', { class: 'muted' }, t))),
      ),
    ),
  );

  async function load() {
    try {
      const rows = await api('GET', '/api/users');
      mount(list, h('table', { class: 'data' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Role'), h('th', {}, 'Status'), h('th', {}, 'Added'))),
        h('tbody', {}, rows.map((u) =>
          h('tr', { class: `clickable${u.active ? '' : ' inactive'}`, onclick: () => edit(u) },
            h('td', {}, h('strong', {}, u.name), u.id === store.user.id && h('span', { class: 'muted small' }, ' (you)')),
            h('td', { style: { textTransform: 'capitalize' } }, u.role),
            h('td', {}, h('span', { class: `badge ${u.active ? 'ok' : ''}` }, u.active ? 'Active' : 'Disabled')),
            h('td', {}, dateTimeFmt(u.created_at)),
          ))),
      ));
    } catch (e) {
      showError(e);
    }
  }

  async function edit(u) {
    const fields = [
      { name: 'name', label: 'Name', required: true, value: u?.name, max: 40 },
      { name: 'role', label: 'Role', type: 'select', value: u?.role || 'cashier',
        options: ['cashier', 'manager', 'admin'].map((r) => ({ value: r, label: r[0].toUpperCase() + r.slice(1) })) },
      { name: 'pin', label: u ? 'New PIN (leave blank to keep)' : 'PIN (4–8 digits)', type: 'pin', required: !u },
    ];
    if (u) fields.push({ name: 'active', label: 'Can log in', type: 'checkbox', value: u.active });
    const r = await formModal({
      title: u ? `Edit ${u.name}` : 'Add staff member',
      size: 'narrow',
      fields,
      onSubmit: (v) => {
        if (v.pin && !/^\d{4,8}$/.test(v.pin)) throw new Error('PIN must be 4–8 digits');
        if (!v.pin) delete v.pin;
        return u ? api('PATCH', `/api/users/${u.id}`, v) : api('POST', '/api/users', v);
      },
    });
    if (r) {
      toast('Saved', 'ok');
      load();
    }
  }

  load();
}
