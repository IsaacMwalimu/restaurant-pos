// Order helpers used by the POS screen: option chooser, split/transfer and merge dialogs.
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, money, amount, modal, toast, icon, orderTitle, elapsed } from '../ui.js';

const ruleText = (g) => {
  if (g.min_select === 1 && g.max_select === 1) return 'Choose 1';
  if (g.min_select === 0 && g.max_select === 1) return 'Optional, choose up to 1';
  if (g.max_select === 0) return g.min_select ? `Choose at least ${g.min_select}` : 'Optional, choose any';
  if (g.min_select === 0) return `Optional, up to ${g.max_select}`;
  return g.min_select === g.max_select ? `Choose ${g.min_select}` : `Choose ${g.min_select}–${g.max_select}`;
};

/**
 * Asks for an item's options, quantity and note.
 * Resolves { modifier_ids, qty, note } or null if cancelled.
 */
export function chooseOptions(item, groups, { qty: startQty = 1 } = {}) {
  return new Promise((resolve) => {
    const picked = new Map(groups.map((g) => [g.id, new Set()]));
    // Preselect the first option of single-choice required groups (the usual default).
    for (const g of groups) if (g.min_select === 1 && g.max_select === 1 && g.modifiers[0]) picked.get(g.id).add(g.modifiers[0].id);
    let qty = startQty;
    let result = null;
    const body = h('div', { class: 'stack', style: { gap: '18px' } });
    const addBtn = h('button', { class: 'ok big', onclick: () => submit() });
    const note = h('input', { placeholder: 'Note for the kitchen (optional)', maxlength: 200 });
    const qtyV = h('span', { class: 'v' });

    const unit = () => item.price_cents + groups.reduce((s, g) =>
      s + g.modifiers.filter((m) => picked.get(g.id).has(m.id)).reduce((a, m) => a + m.price_cents, 0), 0);

    function toggle(g, m) {
      const set = picked.get(g.id);
      if (set.has(m.id)) {
        if (!(g.min_select === 1 && g.max_select === 1)) set.delete(m.id);
      } else {
        if (g.max_select === 1) set.clear();
        else if (g.max_select > 0 && set.size >= g.max_select) return toast(`Up to ${g.max_select} for ${g.name}`);
        set.add(m.id);
      }
      render();
    }

    function render() {
      mount(body,
        groups.map((g) => {
          const n = picked.get(g.id).size;
          const invalid = n < g.min_select;
          return h('div', { class: `opt-group${invalid ? ' invalid' : ''}` },
            h('div', { class: 'gh' }, h('h4', {}, g.name), h('span', { class: 'rule' }, ruleText(g))),
            h('div', { class: 'opt-chips' },
              g.modifiers.map((m) =>
                h('button', { class: `opt-chip${picked.get(g.id).has(m.id) ? ' on' : ''}`, onclick: () => toggle(g, m) },
                  h('span', {}, m.name),
                  h('span', { class: 'p' }, m.price_cents ? `${m.price_cents > 0 ? '+' : '−'}${amount(Math.abs(m.price_cents))}` : ''),
                ),
              ),
            ),
          );
        }),
        h('div', { class: 'row', style: { gap: '14px' } },
          h('div', { class: 'stepper' },
            h('button', { class: 'ghost', 'aria-label': 'Less', onclick: () => { qty = Math.max(1, qty - 1); render(); } }, icon('minus', 20)),
            qtyV,
            h('button', { class: 'ghost', 'aria-label': 'More', onclick: () => { qty = Math.min(999, qty + 1); render(); } }, icon('plus', 20)),
          ),
          h('div', { style: { flex: 1, minWidth: '180px' } }, note),
        ),
      );
      qtyV.textContent = qty;
      const ok = groups.every((g) => picked.get(g.id).size >= g.min_select);
      addBtn.disabled = !ok;
      mount(addBtn, icon('plus', 20), `Add ${qty > 1 ? `${qty} · ` : ''}${money(unit() * qty)}`);
    }

    function submit() {
      result = { modifier_ids: [...picked.values()].flatMap((s) => [...s]), qty, note: note.value.trim() || undefined };
      m.close();
    }

    const m = modal({
      title: `${item.icon ? `${item.icon} ` : ''}${item.name}`,
      body: [body],
      footer: [h('button', { class: 'big', onclick: () => m.close() }, 'Cancel'), addBtn],
      autofocus: false,
      onClose: () => resolve(result),
    });
    render();
  });
}

/**
 * Split or transfer: pick lines (and part quantities), then where they go.
 * Resolves the server result { source, target } or null.
 */
export function splitDialog(order, tables) {
  return new Promise((resolve) => {
    const lines = order.items.filter((i) => i.status !== 'void');
    const sel = new Map(); // line id -> qty
    let result = null;
    const list = h('div', { class: 'pick-list move-lines', style: { maxHeight: '300px' } });
    const summary = h('div', { class: 'split-bar' });
    const dests = h('div', { class: 'stack', style: { gap: '8px' } });

    function renderLines() {
      mount(list, lines.map((l) => {
        const on = sel.has(l.id);
        const n = sel.get(l.id) ?? l.qty;
        return h('div', { class: 'ml' },
          h('input', { type: 'checkbox', checked: on, onchange: (e) => { if (e.target.checked) sel.set(l.id, l.qty); else sel.delete(l.id); renderLines(); } }),
          h('div', {},
            h('div', { class: 'strong' }, `${l.qty}× ${l.name}`),
            l.modifiers.length > 0 && h('div', { class: 'small muted' }, l.modifiers.map((m) => m.name).join(', ')),
          ),
          on && l.qty > 1
            ? h('div', { class: 'stepper' },
                h('button', { class: 'ghost', onclick: () => { sel.set(l.id, Math.max(1, n - 1)); renderLines(); } }, icon('minus', 16)),
                h('span', { class: 'v' }, n),
                h('button', { class: 'ghost', onclick: () => { sel.set(l.id, Math.min(l.qty, n + 1)); renderLines(); } }, icon('plus', 16)),
              )
            : h('span', { class: 'num strong' }, amount(l.qty * l.price_cents)),
        );
      }));
      const total = [...sel].reduce((s, [id, q]) => s + q * lines.find((l) => l.id === id).price_cents, 0);
      mount(summary, icon('split', 18),
        sel.size ? `${[...sel.values()].reduce((a, b) => a + b, 0)} item(s) selected · ${money(total)}` : 'Tick the items to move',
        h('span', { class: 'spacer' }),
        h('button', { class: 'sm ghost', onclick: () => { lines.forEach((l) => sel.set(l.id, l.qty)); renderLines(); } }, 'Select all'));
      dests.querySelectorAll('button').forEach((b) => (b.disabled = !sel.size));
    }

    async function go(target) {
      try {
        result = await api('POST', `/api/orders/${order.id}/move-items`, {
          items: [...sel].map(([id, qty]) => ({ id, qty })),
          target,
        });
        m.close();
      } catch (e) {
        toast(e.message, 'error');
      }
    }

    async function pickTable() {
      const open = await api('GET', '/api/orders/open');
      const busy = new Map(open.filter((o) => o.table_id).map((o) => [o.table_id, o]));
      const pm = modal({
        title: 'Move to which table?',
        body: [h('div', { class: 'table-grid', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))' } },
          tables.filter((t) => t.id !== order.table_id).map((t) => {
            const o = busy.get(t.id);
            return h('button', { class: `table-tile${o ? ' busy' : ''}`, style: { minHeight: '88px' }, onclick: () => { pm.close(); go({ table_id: t.id }); } },
              h('span', { class: 'tname', style: { fontSize: '1.2rem' } }, t.name),
              h('span', { class: 'tmeta' }, o ? `adds to bill · ${amount(o.total_cents)}` : 'free'));
          }))],
      });
    }

    async function pickBill() {
      const open = (await api('GET', '/api/orders/open')).filter((o) => o.id !== order.id);
      const pm = modal({
        title: 'Move onto which bill?',
        body: [open.length
          ? h('div', { class: 'pick-list' }, open.map((o) =>
              h('div', { class: 'opt', onclick: () => { pm.close(); go({ order_id: o.id }); } },
                h('strong', {}, orderTitle(o)), h('span', { class: 'muted small' }, `#${o.id} · ${o.user_name}`),
                h('span', { class: 'spacer' }), h('span', { class: 'num' }, amount(o.total_cents)))))
          : h('p', { class: 'muted' }, 'There are no other open bills.')],
      });
    }

    const dest = (iconName, label, sub, fn) =>
      h('button', { onclick: fn }, icon(iconName, 20), h('span', { class: 'txt' }, label, h('small', {}, sub)));
    mount(dests,
      h('div', { class: 'action-list' },
        dest('split', 'Split onto a new bill', order.table_name ? `Same table (${order.table_name}), paid separately` : 'Paid separately', () => go({ new: true })),
        tables.length > 0 && dest('move', 'Move to another table', 'Joins that table’s bill, or opens one', pickTable),
        dest('receipt', 'Move onto another open bill', 'Any open dine-in or takeaway bill', pickBill),
      ),
    );

    const m = modal({
      title: `Split or move items · ${orderTitle(order)}`,
      size: 'wide',
      body: [summary, list, h('h4', {}, 'Move the selected items to'), dests],
      autofocus: false,
      onClose: () => resolve(result),
    });
    renderLines();
  });
}

/** Choose another open bill to pull into this one. Resolves the merged order or null. */
export async function mergeDialog(order) {
  const open = (await api('GET', '/api/orders/open')).filter((o) => o.id !== order.id);
  return new Promise((resolve) => {
    let result = null;
    const m = modal({
      title: `Merge into ${orderTitle(order)}`,
      body: [
        h('p', { class: 'muted' }, 'Everything on the bill you pick moves onto this one, and that bill closes. Bills with payments on them can’t be merged.'),
        open.length
          ? h('div', { class: 'pick-list' }, open.map((o) =>
              h('div', { class: 'opt', onclick: async () => {
                try {
                  result = await api('POST', `/api/orders/${order.id}/merge`, { source_order_id: o.id });
                  m.close();
                } catch (e) {
                  toast(e.message, 'error');
                }
              } },
                icon(o.type === 'dine_in' ? 'utensils' : 'bag', 18),
                h('div', {}, h('strong', {}, orderTitle(o)), h('div', { class: 'small muted' }, `#${o.id} · ${o.item_count} items · ${elapsed(o.created_at)}`)),
                h('span', { class: 'spacer' }),
                o.paid_cents > 0 && h('span', { class: 'badge warn' }, 'has payments'),
                h('span', { class: 'num strong' }, money(o.total_cents)))))
          : h('p', { class: 'muted' }, 'There are no other open bills to merge.'),
      ],
      onClose: () => resolve(result),
    });
  });
}

export const currency = () => store.settings.currency;
