// Settings: business & tax (admin), cash drawer & backups (admin), tables (manager), appearance (everyone here).
import { api } from '../api.js';
import { store, can } from '../store.js';
import {
  h, mount, fieldEl, readFields, formModal, toast, showError, icon, pageHead, btn, emptyState, getTheme, setTheme,
  confirmDialog, download,
} from '../ui.js';

export default function settingsView(root) {
  let tab = can('admin') ? 'business' : 'tables';
  const tabsEl = h('div', { class: 'tabs' });
  const body = h('div', {});
  mount(root, h('div', { class: 'page' }, pageHead('Settings'), tabsEl, body));

  function render() {
    const tabs = [
      can('admin') && ['business', 'Business & tax'],
      can('admin') && ['till', 'Till & cash'],
      ['tables', 'Tables'],
      can('admin') && ['backups', 'Backups'],
      ['appearance', 'Appearance'],
    ].filter(Boolean);
    mount(tabsEl, tabs.map(([k, l]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; render(); } }, l)));
    if (tab === 'business') settingsForm(businessFields(), 'Save');
    else if (tab === 'till') settingsForm(tillFields(), 'Save');
    else if (tab === 'tables') loadTables();
    else if (tab === 'backups') loadBackups();
    else renderAppearance();
  }

  // ---- Settings forms ----

  function businessFields() {
    const s = store.settings;
    return [
      { name: 'business_name', label: 'Business name', required: true, value: s.business_name },
      { name: 'address', label: 'Address', value: s.address },
      [{ name: 'phone', label: 'Phone', value: s.phone }, { name: 'tax_id', label: 'Tax PIN / registration no.', value: s.tax_id }],
      [
        { name: 'currency', label: 'Currency', value: s.currency, help: 'Shown on screens and receipts, e.g. KES' },
        { name: 'mobile_money_label', label: 'Mobile money name', value: s.mobile_money_label, help: 'e.g. M-Pesa' },
      ],
      [{ name: 'tax_label', label: 'Tax name', value: s.tax_label, help: 'e.g. VAT' }, { name: 'tax_rate', label: 'Tax rate (%)', type: 'number', value: s.tax_rate }],
      { name: 'tax_inclusive', label: 'Menu prices already include tax', type: 'checkbox', value: s.tax_inclusive === '1' },
      { name: 'receipt_footer', label: 'Receipt footer', type: 'textarea', value: s.receipt_footer },
    ];
  }

  function tillFields() {
    const s = store.settings;
    return [
      { name: 'require_shift_for_cash', label: 'Require an open cash shift before taking cash', type: 'checkbox', value: s.require_shift_for_cash === '1' },
      { name: 'cash_denominations', label: 'Notes & coins used when counting the drawer', value: s.cash_denominations, help: 'Separated by commas, largest first, e.g. 1000,500,200,100,50,20,10,5,1' },
      { name: 'print_kitchen_tickets', label: 'Print a kitchen ticket when items are sent', type: 'checkbox', value: s.print_kitchen_tickets === '1' },
      { name: 'auto_print_receipt', label: 'Print the receipt automatically after payment', type: 'checkbox', value: s.auto_print_receipt === '1' },
      { section: 'Service charge & tips', sub: 'Added to the bill before tax. Removing it from a bill needs a manager and is recorded in the audit log.' },
      [
        { name: 'service_charge_rate', label: 'Service charge (%)', type: 'number', value: s.service_charge_rate, help: '0 = no service charge' },
        { name: 'service_charge_label', label: 'Name on the bill', value: s.service_charge_label, help: 'e.g. Service charge, Service' },
      ],
      [
        { name: 'service_charge_dine_in_only', label: 'Dine-in bills only (not takeaway)', type: 'checkbox', value: s.service_charge_dine_in_only === '1' },
        { name: 'service_charge_min_guests', label: 'Only for parties of at least', type: 'number', value: s.service_charge_min_guests, help: 'guests; 0 = every party' },
      ],
      { name: 'tips_enabled', label: 'Offer a tip when paying by card, mobile money or cash', type: 'checkbox', value: s.tips_enabled === '1' },
    ];
  }

  function settingsForm(fields, submitLabel) {
    const err = h('div', { class: 'form-error hidden' });
    const form = h('form', { class: 'card card-pad stack', style: { maxWidth: '760px' }, onsubmit: (e) => { e.preventDefault(); save(); } },
      err,
      fields.map((f) => (Array.isArray(f) ? h('div', { class: 'grid-2' }, f.map(fieldEl))
        : f.section ? h('div', { class: 'form-section' }, h('h3', {}, f.section), f.sub && h('p', { class: 'muted small' }, f.sub))
          : fieldEl(f))),
      tab === 'business' && h('p', { class: 'small muted' }, 'Changing the tax rate affects new and open bills only. Closed bills keep the tax they were charged.'),
      h('div', {}, h('button', { class: 'primary', type: 'submit' }, icon('check', 18), submitLabel)),
    );
    mount(body, form);
    async function save() {
      err.classList.add('hidden');
      try {
        const v = readFields(form, fields.flat().filter((f) => !f.section));
        if ('tax_rate' in v) v.tax_rate = v.tax_rate ?? 0;
        store.settings = await api('PUT', '/api/settings', v);
        window.dispatchEvent(new Event('settings-changed'));
        toast('Settings saved', 'ok');
      } catch (e) {
        err.textContent = e.message;
        err.classList.remove('hidden');
      }
    }
  }

  // ---- Tables ----

  async function loadTables() {
    try {
      const rows = await api('GET', '/api/tables');
      mount(body, h('div', { class: 'card', style: { maxWidth: '760px' } },
        h('div', { class: 'card-head' },
          h('div', {}, h('h3', {}, 'Dining tables'), h('div', { class: 'sub' }, 'Shown on the floor in this order. Hide a table rather than deleting it.')),
          h('span', { class: 'spacer' }),
          btn('Add table', 'plus', { class: 'sm primary', onclick: () => editTable(null, rows.length) })),
        rows.length
          ? h('table', { class: 'data' },
              h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', { class: 'num' }, 'Seats'), h('th', { class: 'num' }, 'Order'), h('th', {}, ''))),
              h('tbody', {}, rows.map((t) =>
                h('tr', { class: `clickable${t.active ? '' : ' inactive'}`, onclick: () => editTable(t) },
                  h('td', {}, h('strong', {}, t.name)), h('td', { class: 'num' }, t.seats), h('td', { class: 'num' }, t.sort),
                  h('td', {}, !t.active && h('span', { class: 'badge' }, 'Hidden'))))))
          : emptyState('utensils', 'No tables yet.'),
      ));
    } catch (e) {
      showError(e);
    }
  }

  async function editTable(t, count = 0) {
    const r = await formModal({
      title: t ? `Edit ${t.name}` : 'New table',
      size: 'narrow',
      fields: [
        { name: 'name', label: 'Name', required: true, value: t?.name ?? `T${count + 1}`, max: 30 },
        [{ name: 'seats', label: 'Seats', type: 'number', value: t?.seats ?? 4 }, { name: 'sort', label: 'Order', type: 'number', value: t?.sort ?? count + 1 }],
        { name: 'active', label: 'Show on the floor', type: 'checkbox', value: t ? t.active : 1 },
      ],
      onSubmit: (v) => (t ? api('PATCH', `/api/tables/${t.id}`, v) : api('POST', '/api/tables', v)),
    });
    if (r) loadTables();
  }

  // ---- Backups ----

  async function loadBackups() {
    let info;
    try {
      info = await api('GET', '/api/backups');
    } catch (e) {
      return showError(e);
    }
    const s = store.settings;
    const kindLabel = { auto: ['Daily', 'info'], manual: ['Manual', ''], 'pre-restore': ['Before restore', 'warn'] };
    const fileInput = h('input', { type: 'file', accept: '.db', class: 'hidden', onchange: (e) => restore(e.target.files[0]) });
    mount(body,
      info.restore_pending && h('div', { class: 'shift-banner' }, icon('alert', 20),
        h('span', {}, 'A restore is waiting. Restart the POS to finish it — the current data is saved as a “Before restore” backup first.'),
        h('span', { class: 'spacer' }),
        btn('Cancel restore', 'x', { class: 'sm', onclick: async () => { await api('POST', '/api/backups/restore/cancel'); loadBackups(); } }),
        btn('Restart now', 'refresh', { class: 'sm primary', onclick: restartServer })),
      h('div', { class: 'report-grid', style: { alignItems: 'start' } },
        h('div', { class: 'card card-pad stack' },
          h('h3', {}, 'Back up now'),
          h('p', { class: 'muted' }, 'Download a copy of everything — sales, menu, stock, customers, staff — as one file. Keep copies off this computer (USB drive, email, cloud folder).'),
          h('div', { class: 'row' },
            btn('Download backup', 'download', { class: 'primary', onclick: () => { download('/api/backups/download'); setTimeout(loadBackups, 1500); } }),
            btn('Save a copy on this computer', 'database', { onclick: async () => { await api('POST', '/api/backups'); toast('Backup saved', 'ok'); loadBackups(); } })),
          h('hr', { style: { border: 0, borderTop: '1px solid var(--line)', width: '100%', margin: '6px 0' } }),
          h('h3', {}, 'Automatic backups'),
          autoForm(s),
          h('p', { class: 'small muted' }, `Saved in ${info.folder}`),
        ),
        h('div', { class: 'card card-pad stack' },
          h('h3', {}, 'Restore from a backup'),
          h('p', { class: 'muted' }, 'Replaces ALL current data with the backup. Your current data is kept as a “Before restore” copy, just in case.'),
          h('div', { class: 'drop', onclick: () => fileInput.click() }, icon('upload', 26), 'Choose a backup file (.db)'),
          fileInput,
        ),
      ),
      h('div', { class: 'card', style: { marginTop: '16px' } },
        h('div', { class: 'card-head' }, h('h3', {}, 'Saved backups')),
        info.files.length
          ? h('table', { class: 'data' },
              h('thead', {}, h('tr', {}, h('th', {}, 'File'), h('th', {}, 'Type'), h('th', {}, 'Saved'), h('th', { class: 'num' }, 'Size'), h('th', {}, ''))),
              h('tbody', {}, info.files.map((f) =>
                h('tr', {},
                  h('td', {}, h('strong', {}, f.name)),
                  h('td', {}, h('span', { class: `badge ${kindLabel[f.kind][1]}` }, kindLabel[f.kind][0])),
                  h('td', {}, new Date(f.modified).toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })),
                  h('td', { class: 'num' }, `${(f.size / 1024).toFixed(0)} KB`),
                  h('td', { class: 'right' }, btn('Download', 'download', { class: 'sm ghost', onclick: () => download(`/api/backups/file/${encodeURIComponent(f.name)}`) })),
                ))))
          : emptyState('database', 'No backups yet.'),
      ),
    );

    async function restore(file) {
      if (!file) return;
      const ok = await confirmDialog(`Restore “${file.name}”? All current data will be replaced when the POS restarts.`, { title: 'Replace all data?', okLabel: 'Restore', danger: true });
      if (!ok) return;
      try {
        const res = await fetch('/api/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Restore failed');
        toast('Backup accepted — restart the POS to finish', 'ok');
        loadBackups();
      } catch (e) {
        showError(e);
      }
    }
  }

  function autoForm(s) {
    const fields = [
      { name: 'auto_backup', label: 'Make a backup automatically every day', type: 'checkbox', value: s.auto_backup === '1' },
      { name: 'backup_keep_days', label: 'Keep daily backups for (days)', type: 'number', value: s.backup_keep_days },
    ];
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault();
      try {
        store.settings = await api('PUT', '/api/settings', readFields(form, fields));
        toast('Saved', 'ok');
      } catch (err) {
        showError(err);
      }
    } }, fields.map(fieldEl), h('div', {}, h('button', { type: 'submit', class: 'sm' }, 'Save')));
    return form;
  }

  async function restartServer() {
    try {
      await api('POST', '/api/system/restart');
      toast('Restarting… this page reloads in a few seconds');
      const wait = async (n) => {
        try {
          await fetch('/api/auth/users');
          location.reload();
        } catch {
          if (n > 0) setTimeout(() => wait(n - 1), 1000);
        }
      };
      setTimeout(() => wait(30), 2500);
    } catch (e) {
      showError(e);
    }
  }

  // ---- Appearance ----

  function renderAppearance() {
    const cur = getTheme();
    const opt = (k, label, sub, iconName) =>
      h('button', { class: `user-tile${cur === k ? ' on' : ''}`, style: { minHeight: '120px' }, onclick: () => { setTheme(k); renderAppearance(); } },
        h('span', { class: 'avatar' }, icon(iconName, 20)), h('span', {}, label, h('small', {}, sub)));
    mount(body, h('div', { class: 'card card-pad stack', style: { maxWidth: '760px' } },
      h('h3', {}, 'Theme'),
      h('p', { class: 'muted' }, 'Remembered on this device only, so the kitchen screen and the till can differ.'),
      h('div', { class: 'user-tiles' },
        opt('light', 'Light', 'Bright rooms, daytime', 'sun'),
        opt('dark', 'Dark', 'Evenings, less glare', 'moon'),
        opt('system', 'Match device', 'Follows the computer’s setting', 'settings'),
      ),
    ));
  }

  render();
}
