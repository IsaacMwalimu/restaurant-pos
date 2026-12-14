// Order history: search past orders, view details, reprint, refund (void).
import { api, withApproval } from '../api.js';
import { store, can } from '../store.js';
import { h, mount, money, amount, modal, formModal, toast, showError, dateTimeFmt, timeFmt, methodLabel, orderTitle, todayStr, debounce, pageHead, searchBox, icon } from '../ui.js';
import { printHtml, receiptHtml, billHtml } from '../print.js';

const STATUS_BADGE = { open: 'info', paid: 'ok', void: 'danger' };

export function statusBadge(s) {
  return h('span', { class: `badge ${STATUS_BADGE[s] || ''}` }, s);
}

/** Order detail dialog, usable from any screen. onChange runs after a void. */
export async function showOrderDetail(id, onChange) {
  let o;
  try {
    o = await api('GET', `/api/orders/${id}`);
  } catch (e) {
    return showError(e);
  }
  const row = (label, value) => value && h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', { class: 'muted' }, label), h('span', {}, value));
  // Managers see the bill's audit trail.
  const historyBox = can('manager') ? h('div', {}) : null;
  if (historyBox) {
    api('GET', `/api/audit/order/${id}`).then((rows) => {
      if (!rows.length) return;
      mount(historyBox, h('div', { class: 'stack', style: { gap: '6px' } },
        h('strong', { class: 'ico-line' }, icon('shield', 15), 'History'),
        h('div', { class: 'mini-trail' }, rows.map((e) =>
          h('div', { class: `t ${e.severity}` },
            h('span', { class: 'when' }, timeFmt(e.created_at)),
            h('span', {}, h('b', {}, e.label), ' — ', e.summary,
              h('span', { class: 'muted' }, ` · ${e.user_name || ''}${e.approved_by_name ? `, approved by ${e.approved_by_name}` : ''}`)))))));
    }).catch(() => {});
  }
  const m = modal({
    title: `Order #${o.id}`,
    size: 'wide',
    body: [
      h('div', { class: 'row' }, statusBadge(o.status), h('strong', {}, orderTitle(o)), h('span', { class: 'spacer' }), h('span', { class: 'muted' }, dateTimeFmt(o.created_at))),
      h('div', { class: 'grid-2' },
        h('div', { class: 'stack', style: { gap: '4px' } },
          row('Opened by', o.user_name),
          row('Guests', o.guests),
          row('Customer', o.customer_name),
          row('Closed', o.closed_at && `${dateTimeFmt(o.closed_at)} by ${o.closed_by_name || ''}`),
        ),
        h('div', { class: 'stack', style: { gap: '4px' } },
          row('Discount', o.discount_cents ? `${amount(o.discount_cents)} — ${o.discount_reason || ''} (${o.discount_by_name || ''})` : null),
          row('Service charge', o.service_waived_by ? `removed by ${o.service_waived_by_name || 'a manager'}` : null),
          row('Voided', o.voided_at && `${dateTimeFmt(o.voided_at)} by ${o.voided_by_name || ''}`),
          row('Void reason', o.void_reason),
        ),
      ),
      h('div', { class: 'card table-wrap' },
        h('table', { class: 'data' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Qty'), h('th', {}, 'Item'), h('th', {}, 'Status'), h('th', { class: 'num' }, 'Price'), h('th', { class: 'num' }, 'Amount'))),
          h('tbody', {},
            o.items.map((i) =>
              h('tr', { class: i.status === 'void' ? 'inactive' : '' },
                h('td', {}, i.qty),
                h('td', {}, i.name,
                  i.modifiers?.length > 0 && h('div', { class: 'small muted' }, i.modifiers.map((m) => `${m.name}${m.price_cents ? ` (+${amount(m.price_cents)})` : ''}`).join(', ')),
                  i.promo_name && h('div', { class: 'small deal-text' }, `${i.promo_name}${i.base_price_cents > i.price_cents ? ` · was ${amount(i.base_price_cents)}` : ''}`),
                  i.note && h('div', { class: 'small warn-text' }, i.note),
                  i.void_reason && h('div', { class: 'small bad-text' }, `Void: ${i.void_reason}`)),
                h('td', {}, h('span', { class: 'badge' }, i.status)),
                h('td', { class: 'num' }, amount(i.price_cents)),
                h('td', { class: 'num' }, amount(i.qty * i.price_cents)),
              ),
            ),
          ),
        ),
      ),
      h('div', { class: 'grid-2' },
        h('div', { class: 'stack', style: { gap: '4px' } },
          h('strong', {}, 'Payments'),
          o.payments.length
            ? o.payments.map((p) => row(`${methodLabel(p.method)}${p.reference ? ` · ${p.reference}` : ''}${p.customer_name ? ` · ${p.customer_name}` : ''} · ${timeFmt(p.created_at)}`, amount(p.amount_cents)))
            : h('span', { class: 'muted' }, 'None'),
          o.tip_cents > 0 && row('Tips (on top)', amount(o.tip_cents)),
          o.change_cents > 0 && row('Change given', amount(o.change_cents)),
        ),
        h('div', { class: 'stack', style: { gap: '4px' } },
          row('Subtotal', amount(o.subtotal_cents)),
          o.promo_cents > 0 && row('Deals', `−${amount(o.promo_cents)}`),
          o.discount_cents > 0 && row('Discount', `−${amount(o.discount_cents)}`),
          o.service_cents > 0 && row(`${store.settings.service_charge_label || 'Service charge'} ${Math.round(o.service_rate * 100) / 100}%`, amount(o.service_cents)),
          row('Tax', amount(o.tax_cents)),
          h('div', { class: 'row', style: { justifyContent: 'space-between', fontWeight: 750, fontSize: '1.1rem' } }, h('span', {}, 'Total'), h('span', {}, money(o.total_cents))),
        ),
      ),
      historyBox,
    ],
    footer: [
      o.status === 'paid' && h('button', { class: 'danger left', onclick: () => refund() }, 'Void / refund'),
      o.status === 'open' && h('button', { class: 'left', onclick: () => { m.close(); location.hash = `#/pos/${o.id}`; } }, 'Open in POS'),
      o.status === 'open'
        ? h('button', { onclick: () => {
            printHtml(billHtml(o));
            api('POST', `/api/orders/${o.id}/printed`, { kind: 'bill' }).catch(() => {});
          } }, 'Print bill')
        : h('button', { onclick: () => {
            printHtml(receiptHtml(o, { copy: true }));
            api('POST', `/api/orders/${o.id}/printed`, { kind: 'receipt' }).catch(() => {});
          } }, 'Reprint receipt'),
      h('button', { class: 'primary', onclick: () => m.close() }, 'Close'),
    ],
  });

  function refund() {
    formModal({
      title: `Void paid order #${o.id}?`,
      size: 'narrow',
      fields: [{ name: 'reason', label: 'Reason', required: true, placeholder: 'e.g. refund — wrong order' }],
      extraBody: [h('p', { class: 'muted small', style: { margin: 0 } },
        'Use this when you refund the customer. Ingredients go back into stock and any credit charge is reversed. Hand back the money yourself.')],
      submitLabel: 'Void order',
      onSubmit: async (v) => {
        await withApproval('POST', `/api/orders/${o.id}/void`, { reason: v.reason });
        toast(`Order #${o.id} voided`);
        m.close();
        onChange?.();
      },
    });
  }
}

export default function ordersView(root) {
  const f = { from: todayStr(), to: todayStr(), status: '', q: '' };
  const list = h('div', { class: 'card table-wrap' });
  const summary = h('span', { class: 'muted' });

  const input = (key, attrs) => h('input', { ...attrs, value: f[key], onchange: (e) => { f[key] = e.target.value; load(); } });

  mount(root,
    h('div', { class: 'page' },
      pageHead('Orders', summary),
      h('div', { class: 'toolbar' },
        h('label', { class: 'field', style: { width: '170px' } }, h('span', {}, 'From'), input('from', { type: 'date' })),
        h('label', { class: 'field', style: { width: '170px' } }, h('span', {}, 'To'), input('to', { type: 'date' })),
        h('label', { class: 'field', style: { width: '150px' } }, h('span', {}, 'Status'),
          h('select', { onchange: (e) => { f.status = e.target.value; load(); } },
            [['', 'All'], ['open', 'Open'], ['paid', 'Paid'], ['void', 'Void']].map(([v, l]) => h('option', { value: v }, l)))),
        h('div', { class: 'field', style: { flex: 1, minWidth: '220px' } }, h('span', {}, 'Search'),
          searchBox({ placeholder: 'Bill #, table, name, staff…', oninput: debounce((e) => { f.q = e.target.value; load(); }, 300) })),
      ),
      list,
    ),
  );

  async function load() {
    try {
      const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
      const rows = await api('GET', `/api/orders?${params}`);
      const paid = rows.filter((r) => r.status === 'paid');
      summary.textContent = `${rows.length} orders · ${money(paid.reduce((s, r) => s + r.total_cents, 0))} paid`;
      mount(list, rows.length
        ? h('table', { class: 'data' },
            h('thead', {}, h('tr', {}, ['#', 'Time', 'Order', 'Staff', 'Customer', 'Status', 'Paid by', 'Total'].map((t, i) => h('th', { class: i === 7 ? 'num' : '' }, t)))),
            h('tbody', {}, rows.map((r) =>
              h('tr', { class: 'clickable', onclick: () => showOrderDetail(r.id, load) },
                h('td', {}, r.id),
                h('td', {}, dateTimeFmt(r.created_at)),
                h('td', {}, orderTitle(r)),
                h('td', {}, r.user_name),
                h('td', {}, r.customer_name || ''),
                h('td', {}, statusBadge(r.status)),
                h('td', {}, (r.methods || '').split(',').filter(Boolean).map(methodLabel).join(', ')),
                h('td', { class: 'num' }, amount(r.total_cents)),
              ))),
          )
        : h('div', { class: 'empty' }, 'No orders found for these filters.'));
    } catch (e) {
      showError(e);
    }
  }

  load();
}
