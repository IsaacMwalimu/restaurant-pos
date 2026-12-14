// Front of house: table floor → order screen (menu + paper docket) → payment.
import { api, withApproval } from '../api.js';
import { store } from '../store.js';
import {
  h, mount, money, amount, toast, showError, modal, formModal, elapsed, minutesSince, timeFmt, orderTitle,
  centsToInput, icon, btn, searchBox, emptyState, fig,
} from '../ui.js';
import { printHtml, receiptHtml, billHtml, kitchenTicketHtml } from '../print.js';
import { openPayModal } from './pay.js';
import { pickCustomer } from './customers.js';
import { chooseOptions, splitDialog, mergeDialog } from './order-tools.js';
import { openShiftDialog } from './shifts.js';
import { showShortcuts } from '../app.js';
import { tileDeal, dealBadge, isRunning } from '../deals.js';

const FAV = '__fav';

export default function posView(root, arg) {
  const S = { boot: null, open: [], mode: 'floor', order: null, draft: null, cat: null, search: '', mult: '' };
  let alive = true;
  let timer = null;

  // Serialise every change so fast taps never race each other.
  let queue = Promise.resolve();
  const run = (fn) => (queue = queue.then(() => (alive ? fn() : null)).catch(showError));

  const groupsFor = (item) => (item.group_ids || []).map((id) => S.boot.modifier_groups.find((g) => g.id === id)).filter(Boolean);

  // ---- Shift banner ---------------------------------------------------------

  function shiftBanner() {
    if (S.boot.shift || store.settings.require_shift_for_cash !== '1') return null;
    return h('div', { class: 'shift-banner' },
      icon('alert', 20),
      h('span', {}, 'No shift is open. Open one before taking cash.'),
      h('span', { class: 'spacer' }),
      btn('Open shift', 'cash', { class: 'sm primary', onclick: async () => {
        const s = await openShiftDialog();
        if (s) {
          S.boot.shift = s;
          renderFloor();
        }
      } }),
    );
  }

  // ---- Floor ----------------------------------------------------------------

  async function showFloor() {
    S.mode = 'floor';
    S.order = null;
    S.draft = null;
    S.mult = '';
    await loadFloor();
  }

  async function loadFloor() {
    const [open, shift] = await Promise.all([api('GET', '/api/orders/open'), api('GET', '/api/shifts/current')]);
    S.open = open;
    S.boot.shift = shift;
    if (alive && S.mode === 'floor') renderFloor();
  }

  function renderFloor() {
    const byTable = new Map();
    for (const o of S.open.filter((x) => x.table_id)) {
      if (!byTable.has(o.table_id)) byTable.set(o.table_id, []);
      byTable.get(o.table_id).push(o);
    }
    const others = S.open.filter((o) => !o.table_id);
    const openValue = S.open.reduce((s, o) => s + o.total_cents, 0);
    const total = S.boot.tables.length;
    const seated = byTable.size;
    const unsent = [...byTable.values()].filter((os) => os.some((o) => o.pending_count)).length;
    const tables = S.boot.tables.filter((t) => {
      const busy = byTable.has(t.id);
      return S.floorFilter === 'free' ? !busy : S.floorFilter === 'seated' ? busy : true;
    });
    mount(root,
      h('div', { class: 'floor' },
        shiftBanner(),
        h('div', { class: 'floor-head' },
          h('h1', {}, 'Tables'),
          h('div', { class: 'floor-stats' },
            h('span', { class: 'row nowrap', style: { gap: '10px' } },
              h('span', { class: 'floor-summary', title: `${seated} seated, ${total - seated} free` },
                h('i', { style: { width: `${total ? (seated / total) * 100 : 0}%`, background: 'var(--saffron)' } }),
                h('i', { style: { flex: 1, background: 'color-mix(in srgb, var(--basil) 45%, transparent)' } })),
              h('span', {}, h('b', {}, seated), `of ${total} seated`)),
            h('span', {}, h('b', {}, S.open.length), S.open.length === 1 ? 'open bill' : 'open bills'),
            h('span', { class: 'row nowrap', style: { gap: '6px' } }, fig(openValue, { cls: 'strong' }), h('span', {}, 'on the floor')),
          ),
          h('span', { class: 'spacer' }),
          h('div', { class: 'seg floor-filter' },
            [['all', 'All'], ['free', `Free ${total - seated}`], ['seated', `Seated ${seated}`]].map(([k, l]) =>
              h('button', { class: (S.floorFilter || 'all') === k ? 'on' : '', onclick: () => { S.floorFilter = k; renderFloor(); } }, l))),
          btn('Takeaway', 'bag', { class: 'primary big', onclick: () => startOrder({ type: 'takeaway' }) }),
        ),
        unsent > 0 && h('div', { class: 'legend-row', style: { marginBottom: '12px' } },
          h('span', { class: 'bad-text' }, h('i', { style: { background: 'var(--chili)' } }), `${unsent} table${unsent === 1 ? ' has' : 's have'} items not sent to the kitchen`)),
        h('section', { class: 'floor-section' },
          S.boot.tables.length
            ? tables.length
              ? h('div', { class: 'table-grid' }, tables.map((t) => tableTile(t, byTable.get(t.id) || [])))
              : h('p', { class: 'muted' }, S.floorFilter === 'free' ? 'Every table is taken.' : 'No tables are seated right now.')
            : h('div', { class: 'card' }, emptyState('utensils', 'No tables yet. A manager can add them under Settings.')),
        ),
        h('section', { class: 'floor-section' },
          h('h3', {}, 'Takeaway & other bills'),
          h('div', { class: 'table-grid' },
            others.map(orderTile),
            h('button', { class: 'table-tile new-bill', onclick: () => startOrder({ type: 'takeaway' }) }, icon('plus', 26), 'New takeaway'),
          ),
        ),
      ),
    );
  }

  /** A little table with its chairs, drawn to the seat count. */
  function tableGlyph(seats) {
    const n = Math.max(1, Math.min(seats, 12));
    const ends = n >= 7 ? 2 : n === 1 ? 0 : 0;
    const rest = n - ends;
    const top = Math.ceil(rest / 2);
    const bottom = rest - top;
    const cols = Math.max(top, 1);
    const tw = cols * 20 + 12;
    const W = 132;
    const H = 72;
    const tx = (W - tw) / 2;
    const ty = 20;
    const th = 32;
    let s = `<svg viewBox="0 0 ${W} ${H}" fill="none" aria-hidden="true">`;
    s += `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="9" fill="currentColor" opacity="0.35"/>`;
    const chair = (cx, cy, w, hgt) => `<rect x="${cx - w / 2}" y="${cy - hgt / 2}" width="${w}" height="${hgt}" rx="3.5" fill="currentColor"/>`;
    const row = (count, y) => {
      for (let i = 0; i < count; i++) s += chair(tx + 6 + 20 * i + 10 + (cols - count) * 10, y, 14, 7);
    };
    row(top, ty - 8);
    row(bottom, ty + th + 8);
    if (ends) {
      s += chair(tx - 8, ty + th / 2, 7, 14);
      s += chair(tx + tw + 8, ty + th / 2, 7, 14);
    }
    return h('div', { class: 'glyph', ref: (el) => (el.innerHTML = `${s}</svg>`) });
  }

  const ageClass = (mins) => (mins >= 90 ? 'late' : mins >= 45 ? 'warm' : '');

  function busyBody(orders, label) {
    const total = orders.reduce((s, o) => s + o.total_cents, 0);
    const oldest = orders.reduce((a, o) => (a && a.created_at < o.created_at ? a : o), null);
    const mins = minutesSince(oldest.created_at);
    const items = orders.reduce((s, o) => s + o.item_count, 0);
    const pending = orders.some((o) => o.pending_count);
    return [
      h('div', { class: 'top' },
        label,
        h('span', { class: `timer ${ageClass(mins)}`, title: `Seated ${elapsed(oldest.created_at)} ago` }, icon('clock', 12), elapsed(oldest.created_at))),
      h('div', { class: 'bill' },
        fig(total),
        h('div', { class: 'tmeta' }, `${items} item${items === 1 ? '' : 's'} · ${oldest.user_name}`),
        pending
          ? h('span', { class: 'unsent' }, 'Not sent to kitchen')
          : orders.length > 1 && h('span', { class: 'badge bills' }, `${orders.length} bills`)),
      h('div', { class: 'track' }, h('i', { class: ageClass(mins), style: { width: `${Math.min(100, (mins / 120) * 100)}%` } })),
    ];
  }

  function tableTile(t, orders) {
    if (!orders.length) {
      return h('button', { class: 'table-tile', onclick: () => startOrder({ type: 'dine_in', table_id: t.id, table_name: t.name }) },
        h('div', { class: 'top' }, h('span', { class: 'tname' }, t.name), h('span', { class: 'free' }, 'Free')),
        tableGlyph(t.seats),
        h('div', { class: 'foot' }, h('span', { class: 'tmeta' }, `${t.seats} seats`)),
      );
    }
    return h('button', {
      class: 'table-tile busy',
      onclick: () => (orders.length === 1 ? run(() => openOrder(orders[0].id)) : chooseBill(t, orders)),
    }, busyBody(orders, h('span', { class: 'tname' }, t.name)));
  }

  function chooseBill(t, orders) {
    const m = modal({
      title: `${t.name} has ${orders.length} bills`,
      size: 'narrow',
      body: [h('div', { class: 'pick-list' }, orders.map((o) =>
        h('div', { class: 'opt', onclick: () => { m.close(); run(() => openOrder(o.id)); } },
          h('div', {}, h('strong', {}, `Bill #${o.id}`), h('div', { class: 'small muted' }, `${o.item_count} items · ${o.user_name}${o.label ? ` · ${o.label}` : ''}`)),
          h('span', { class: 'spacer' }), h('strong', { class: 'num' }, money(o.total_cents)))))],
    });
  }

  function orderTile(o) {
    return h('button', { class: 'table-tile busy', onclick: () => run(() => openOrder(o.id)) },
      busyBody([o], h('div', {},
        h('div', { class: 'tname', style: { fontSize: '1.3rem' } }, o.label || `#${o.id}`),
        h('div', { class: 'tmeta', style: { display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' } },
          icon(o.type === 'takeaway' ? 'bag' : 'utensils', 13), o.type === 'takeaway' ? `Takeaway #${o.id}` : `Dine-in #${o.id}`))));
  }

  // ---- Order screen -----------------------------------------------------------

  let ticketEl;
  let gridEl;
  let catBarEl;
  let multEl;
  let searchInput;

  function startOrder(draft) {
    S.mode = 'order';
    S.order = null;
    S.draft = draft;
    renderOrderScreen();
  }

  async function openOrder(id) {
    const order = await api('GET', `/api/orders/${id}`);
    if (order.status !== 'open') {
      toast(`Order #${id} is already ${order.status}`);
      return showFloor();
    }
    S.mode = 'order';
    S.order = order;
    S.draft = null;
    renderOrderScreen();
  }

  async function ensureOrder() {
    if (S.order) return;
    try {
      S.order = await api('POST', '/api/orders', S.draft);
    } catch (e) {
      if (e.code === 'TABLE_BUSY' && e.data?.order_id) {
        S.order = await api('GET', `/api/orders/${e.data.order_id}`);
        toast('That table already had a bill — opened it');
      } else throw e;
    }
    S.draft = null;
  }

  async function backToFloor() {
    const o = S.order;
    if (o && o.status === 'open' && o.items.length === 0 && o.payments.length === 0) {
      await api('DELETE', `/api/orders/${o.id}`).catch(() => {});
    }
    await showFloor();
  }

  function renderOrderScreen() {
    const hasFavs = S.boot.items.some((i) => i.favourite);
    if (S.cat === null && hasFavs) S.cat = FAV;
    if (S.cat === FAV && !hasFavs) S.cat = null;
    const searchLabel = searchBox({
      placeholder: 'Search menu   /',
      value: S.search,
      oninput: (e) => { S.search = e.target.value; renderCats(); renderGrid(); },
      onkeydown: (e) => {
        if (e.key === 'Enter') {
          const first = visibleItems()[0];
          if (first) tapItem(first);
        } else if (e.key === 'Escape') {
          e.target.value = '';
          S.search = '';
          e.target.blur();
          renderCats();
          renderGrid();
        }
      },
    });
    searchInput = searchLabel.querySelector('input');
    catBarEl = h('div', { class: 'cat-bar' });
    gridEl = h('div', { class: 'item-grid' });
    ticketEl = h('div', { class: 'ticket' });
    multEl = h('span', {});
    mount(root,
      h('div', { class: 'pos' },
        h('section', { class: 'menu-pane' },
          h('div', { class: 'menu-top' },
            btn('Tables', 'chevronLeft', { onclick: () => run(backToFloor) }),
            searchLabel,
            multEl,
            h('span', { class: 'spacer' }),
            h('button', { class: 'ghost icon-only kbd-btn', title: 'Keyboard shortcuts', onclick: showShortcuts }, icon('keyboard', 20)),
          ),
          catBarEl,
          gridEl,
        ),
        h('div', { class: 'ticket-pane' }, ticketEl),
      ),
    );
    renderCats();
    renderGrid();
    renderTicket();
    renderMult();
  }

  function renderMult() {
    if (!multEl) return;
    mount(multEl, S.mult
      ? h('span', { class: 'qty-chip', title: 'Quantity for the next item. Esc clears it.' }, `${S.mult} ×`,
          h('button', { class: 'sm ghost icon-only', style: { color: 'inherit', minHeight: '24px', width: '24px' }, onclick: () => { S.mult = ''; renderMult(); } }, icon('x', 14)))
      : null);
  }

  function renderCats() {
    const cats = [
      ...(S.boot.items.some((i) => i.favourite) ? [{ id: FAV, name: 'Favourites', star: true }] : []),
      { id: null, name: 'All' },
      ...S.boot.categories,
    ];
    mount(catBarEl, cats.map((c) => {
      const on = S.cat === c.id && !S.search;
      return h('button', {
        class: on ? 'on' : '',
        style: { '--c': c.color },
        onclick: () => {
          S.cat = c.id;
          S.search = '';
          searchInput.value = '';
          renderCats();
          renderGrid();
        },
      }, c.star ? icon('star', 15) : c.id !== null && h('span', { class: 'dot' }), c.name);
    }));
  }

  function visibleItems() {
    const q = S.search.trim().toLowerCase();
    if (q) return S.boot.items.filter((i) => i.name.toLowerCase().includes(q));
    if (S.cat === FAV) return S.boot.items.filter((i) => i.favourite);
    return S.boot.items.filter((i) => S.cat == null || i.category_id === S.cat);
  }

  function renderGrid() {
    const colors = new Map(S.boot.categories.map((c) => [c.id, c.color]));
    const items = visibleItems();
    const now = new Date();
    dealSig = dealSignature(now);
    mount(gridEl, items.length
      ? items.map((i) => {
          const deal = tileDeal(i, S.boot.promotions, now);
          const cut = deal && deal.price < i.price_cents;
          return h('button', {
            class: `item-tile${i.stock_state === 'out' ? ' out' : ''}${deal ? ' deal' : ''}`,
            style: { '--c': colors.get(i.category_id) },
            'data-id': i.id,
            title: (i.group_ids || []).length ? `${i.name} — has options` : i.name,
            onclick: () => tapItem(i),
          },
            h('div', { class: 'art' },
              i.image ? h('img', { src: `/uploads/${i.image}`, alt: '', loading: 'lazy' })
                : i.icon ? h('span', { class: 'emo' }, i.icon)
                  : h('span', { class: 'initial' }, i.name.slice(0, 1))),
            i.stock_state !== 'ok' && h('span', { class: 'flags' }, h('span', { class: `badge ${i.stock_state === 'out' ? 'danger' : 'warn'}` }, i.stock_state === 'out' ? 'Out' : 'Low')),
            deal && h('span', { class: 'deal-ribbon', title: `${deal.promo.name} — ${dealBadge(deal.promo)}` }, icon('zap', 12), deal.promo.kind === 'multibuy' ? `${deal.promo.buy_qty}+${deal.promo.free_qty} free` : dealBadge(deal.promo)),
            h('div', { class: 'body' },
              h('span', { class: 'iname' }, i.name),
              h('div', { class: 'row2' },
                cut
                  ? h('span', { class: 'iprice' }, h('s', {}, amount(i.price_cents)), h('b', {}, amount(deal.price)))
                  : h('span', { class: 'iprice' }, amount(i.price_cents)),
                (i.group_ids || []).length > 0 && h('span', { class: 'opts', title: 'Has options' }, icon('sliders', 15))),
            ),
          );
        })
      : emptyState('search', S.boot.items.length ? 'No items match.' : 'The menu is empty. A manager can add items under Menu.'));
    prevCounts = new Map();
    updateCounts(false);
  }

  // Which deals are running; the grid re-renders when this changes (happy hour starts or ends).
  let dealSig = '';
  const dealSignature = (now = new Date()) =>
    (S.boot?.promotions || []).map((p) => (isRunning(p, now) ? p.id : '')).join(',');

  /** Shows how many of each item are already on the bill, right on its tile. */
  let prevCounts = new Map();
  function updateCounts(animate = true) {
    if (!gridEl) return;
    const counts = new Map();
    for (const it of S.order?.items || []) {
      if (it.status !== 'void' && it.menu_item_id) counts.set(it.menu_item_id, (counts.get(it.menu_item_id) || 0) + it.qty);
    }
    for (const tile of gridEl.querySelectorAll('.item-tile[data-id]')) {
      const id = Number(tile.dataset.id);
      const n = counts.get(id) || 0;
      let badge = tile.querySelector('.count');
      tile.classList.toggle('in-order', n > 0);
      if (!n) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        badge = h('span', { class: 'count' });
        tile.append(badge);
      }
      badge.textContent = n;
      if (animate && n > (prevCounts.get(id) || 0)) {
        badge.classList.remove('bump');
        void badge.offsetWidth;
        badge.classList.add('bump');
      }
    }
    prevCounts = counts;
  }

  async function tapItem(item) {
    const qty = Math.max(1, Math.min(999, Number(S.mult) || 1));
    S.mult = '';
    renderMult();
    const groups = groupsFor(item);
    if (groups.length) {
      const choice = await chooseOptions(item, groups, { qty });
      if (!choice) return;
      return addItem(item, choice);
    }
    addItem(item, { qty });
  }

  function addItem(item, extra = {}) {
    run(async () => {
      await ensureOrder();
      S.order = await api('POST', `/api/orders/${S.order.id}/items`, { menu_item_id: item.id, ...extra });
      renderTicket();
      const lines = ticketEl.querySelector('.lines');
      if (lines) lines.scrollTop = lines.scrollHeight;
    });
  }

  function renderTicket() {
    const o = S.order;
    const d = S.draft;
    const items = o?.items || [];
    const live = items.filter((i) => i.status !== 'void');
    const pending = items.filter((i) => i.status === 'pending').length;
    const s = store.settings;
    const rate = Number(s.tax_rate) || 0;
    const title = o ? (o.type === 'dine_in' ? o.table_name : o.label || 'Takeaway') : d?.type === 'dine_in' ? d.table_name : 'Takeaway';
    const type = (o?.type || d?.type) === 'dine_in' ? 'Dine-in' : 'Takeaway';
    const itemCount = live.reduce((s, i) => s + i.qty, 0);

    // Which lines changed since the last render (for the flash).
    const changed = new Set();
    if (o && lastTicket.id === o.id) {
      for (const i of items) if (lastTicket.qty.get(i.id) !== i.qty) changed.add(i.id);
    }
    lastTicket = { id: o?.id, qty: new Map(items.map((i) => [i.id, i.qty])) };

    mount(ticketEl,
      h('div', { class: 'ticket-head' },
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { class: 'kicker' }, h('span', { class: 'pill' }, type), o ? `Bill #${o.id}` : 'New bill'),
          h('div', { class: 'title' }, title),
          h('div', { class: 'no' },
            itemCount > 0 && h('span', { class: 'count-pill' }, `${itemCount} item${itemCount === 1 ? '' : 's'}`),
            o && h('span', {}, icon('user', 13), o.user_name),
            o?.guests && h('span', {}, icon('users', 13), o.guests),
            o?.customer_name && h('span', {}, icon('tag', 13), o.customer_name),
            o && h('span', {}, icon('clock', 13), elapsed(o.created_at)),
          ),
        ),
        btn('', 'edit', { class: 'sm icon-only', title: 'Order details', onclick: editDetails }),
      ),
      h('div', { class: 'perf' }),
      h('div', { class: 'lines' }, items.length
        ? items.map((i) => lineEl(i, changed.has(i.id)))
        : h('div', { class: 'ticket-empty' }, icon('utensils', 30), 'Tap menu items to add them.',
            h('div', { class: 'hint' }, 'Tip: type', h('span', { class: 'kbd' }, '3'), 'then tap an item to add three'))),
      o && live.length ? [h('div', { class: 'perf' }),
        h('div', { class: 'totals' },
          h('div', { class: 't' }, h('span', {}, 'Subtotal'), h('span', {}, amount(o.subtotal_cents))),
          o.promo_cents > 0 && h('div', { class: 't deal-t' },
            h('span', {}, icon('zap', 13), 'Deals'),
            h('span', {}, `−${amount(o.promo_cents)}`)),
          o.discount_cents > 0 && h('div', { class: 't' },
            h('span', {}, `Discount${o.discount_type === 'percent' ? ` ${o.discount_value}%` : ''}`),
            h('span', {}, `−${amount(o.discount_cents)}`)),
          o.service_cents > 0 && h('div', { class: 't' },
            h('span', {}, `${s.service_charge_label || 'Service charge'} ${trimRate(o.service_rate)}%`),
            h('span', {}, amount(o.service_cents))),
          o.service_waived_by && Number(s.service_charge_rate) > 0 && h('div', { class: 't waived' },
            h('span', {}, `${s.service_charge_label || 'Service charge'} — removed by ${o.service_waived_by_name || 'manager'}`),
            h('span', {}, '—')),
          rate > 0 && h('div', { class: 't', style: { color: 'var(--paper-muted)' } },
            h('span', {}, `${s.tax_label} ${rate}%${s.tax_inclusive === '1' ? ' included' : ''}`),
            h('span', {}, amount(o.tax_cents))),
          h('div', { class: 't grand' }, h('span', {}, 'Total'), fig(o.total_cents)),
          o.paid_cents > 0 && h('div', { class: 't' }, h('span', {}, 'Paid'), h('span', {}, amount(o.paid_cents))),
          o.paid_cents > 0 && h('div', { class: 't bal' }, h('span', {}, 'Balance'), h('span', {}, money(o.balance_cents))),
        )] : null,
      h('div', { class: 'ticket-actions' },
        h('button', { onclick: send, disabled: !pending, title: 'F2' }, icon('send', 20), pending ? `Send ${pending}` : 'Sent'),
        h('button', { onclick: printBill, disabled: !live.length, title: 'F3' }, icon('printer', 20), 'Bill'),
        h('button', { onclick: split, disabled: !live.length, title: 'F6' }, icon('split', 20), 'Split'),
        h('button', { onclick: moreMenu, disabled: !o }, icon('more', 20), 'More'),
        h('button', { class: 'ok pay', onclick: pay, disabled: !live.length, title: 'F4' },
          icon('cash', 22),
          live.length ? (o.balance_cents > 0 ? `Pay ${money(o.balance_cents)}` : 'Close bill') : 'Pay',
          h('span', { class: 'k' }, 'F4')),
      ),
    );
    updateCounts();
  }

  let lastTicket = { id: null, qty: new Map() };
  const trimRate = (r) => String(Math.round(Number(r) * 100) / 100);

  function lineEl(i, flash = false) {
    const status = i.status === 'pending' ? 'Not sent' : i.status === 'void' ? `Void${i.void_reason ? `: ${i.void_reason}` : ''}` : `Sent ${timeFmt(i.sent_at)}`;
    return h('div', { class: `line ${i.status}${flash ? ' flash' : ''}`, onclick: () => editLine(i) },
      h('div', { class: 'q' }, `${i.qty}×`),
      h('div', {},
        h('div', { class: 'n' }, i.name),
        i.modifiers.length > 0 && h('div', { class: 'mods' }, i.modifiers.map((m) => m.name).join(', ')),
        i.promo_name && h('div', { class: 'deal-tag' }, icon('zap', 11), i.promo_name,
          i.base_price_cents > i.price_cents && h('span', {}, ` · was ${amount(i.base_price_cents)}`)),
        i.note && h('div', { class: 'note' }, i.note),
        h('div', { class: 'st' }, status)),
      h('div', { class: 'amt' }, amount(i.qty * i.price_cents)),
    );
  }

  // ---- Line editing -----------------------------------------------------------

  function editLine(i) {
    if (i.status === 'void') return;
    if (i.status === 'sent') return voidLine(i);
    let qty = i.qty;
    const qtyV = h('span', { class: 'v' }, qty);
    const setQty = (n) => {
      qty = Math.max(1, Math.min(999, n));
      qtyV.textContent = qty;
    };
    const note = h('input', { value: i.note || '', placeholder: 'e.g. no onions, well done', maxlength: 200 });
    const m = modal({
      title: i.name,
      size: 'narrow',
      autofocus: false,
      body: [
        i.modifiers.length > 0 && h('p', { class: 'muted' }, i.modifiers.map((x) => x.name).join(', ')),
        h('div', { class: 'row', style: { justifyContent: 'center' } },
          h('div', { class: 'stepper' },
            h('button', { class: 'ghost', onclick: () => setQty(qty - 1) }, icon('minus', 20)),
            qtyV,
            h('button', { class: 'ghost', onclick: () => setQty(qty + 1) }, icon('plus', 20)))),
        h('label', { class: 'field' }, h('span', {}, 'Note for the kitchen'), note),
      ],
      footer: [
        btn('Remove', 'trash', { class: 'danger left', onclick: () => {
          m.close();
          run(async () => {
            S.order = await api('POST', `/api/orders/${S.order.id}/items/${i.id}/remove`, {});
            renderTicket();
          });
        } }),
        h('button', { onclick: () => m.close() }, 'Cancel'),
        h('button', { class: 'primary', onclick: () => {
          m.close();
          run(async () => {
            S.order = await api('PATCH', `/api/orders/${S.order.id}/items/${i.id}`, { qty, note: note.value });
            renderTicket();
          });
        } }, 'Save'),
      ],
    });
  }

  function voidLine(i) {
    formModal({
      title: `Void ${i.qty}× ${i.name}?`,
      size: 'narrow',
      fields: [{ name: 'reason', label: 'Reason', required: true, placeholder: 'e.g. customer changed order', suggestions: ['Customer changed order', 'Wrong item keyed', 'Kitchen mistake', 'Took too long'] }],
      extraBody: [h('p', { class: 'muted small' }, 'This item was already sent to the kitchen, so voiding it needs a manager.')],
      submitLabel: 'Void item',
      onSubmit: async (v) => {
        S.order = await withApproval('POST', `/api/orders/${S.order.id}/items/${i.id}/remove`, { reason: v.reason });
        renderTicket();
        toast('Item voided');
      },
    });
  }

  // ---- Actions ----------------------------------------------------------------

  function send() {
    if (!S.order) return;
    run(async () => {
      const r = await api('POST', `/api/orders/${S.order.id}/send`);
      S.order = r.order;
      renderTicket();
      toast(`Sent ${r.sent.length} item${r.sent.length === 1 ? '' : 's'} to the kitchen`, 'ok');
      const forKitchen = r.sent.filter((i) => i.kitchen);
      if (store.settings.print_kitchen_tickets === '1' && forKitchen.length) printHtml(kitchenTicketHtml(r.order, forKitchen));
    });
  }

  function printBill() {
    if (!S.order) return;
    printHtml(billHtml(S.order));
    api('POST', `/api/orders/${S.order.id}/printed`, { kind: 'bill' }).catch(() => {});
  }

  function split() {
    if (!S.order) return;
    run(async () => {
      const r = await splitDialog(S.order, S.boot.tables);
      if (!r) return;
      toast(`Moved to ${orderTitle(r.target)} (#${r.target.id})`, 'ok');
      if (r.source) {
        S.order = r.source;
        renderTicket();
      } else {
        S.order = r.target;
        renderOrderScreen();
      }
    });
  }

  function editDetails() {
    run(async () => {
      await ensureOrder();
      const o = S.order;
      let customer = o.customer_id ? { id: o.customer_id, name: o.customer_name } : null;
      const custName = h('strong', {}, customer ? customer.name : 'None');
      const custRow = h('div', { class: 'field' },
        h('span', {}, 'Customer'),
        h('div', { class: 'row' },
          custName,
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'sm', onclick: async () => {
            const c = await pickCustomer();
            if (c) {
              customer = c;
              custName.textContent = c.name;
            }
          } }, 'Choose…'),
          h('button', { type: 'button', class: 'sm ghost', onclick: () => {
            customer = null;
            custName.textContent = 'None';
          } }, 'Clear'),
        ),
      );
      renderTicket();
      const open = await api('GET', '/api/orders/open');
      const busy = new Set(open.filter((x) => x.table_id && x.id !== o.id).map((x) => x.table_id));
      formModal({
        title: 'Order details',
        fields: [
          [
            { name: 'type', label: 'Order type', type: 'select', value: o.type, options: [{ value: 'dine_in', label: 'Dine-in' }, { value: 'takeaway', label: 'Takeaway' }] },
            { name: 'table_id', label: 'Table (dine-in)', type: 'select', value: o.table_id ?? '',
              options: [{ value: '', label: '—' }, ...S.boot.tables.filter((t) => !busy.has(t.id) || t.id === o.table_id).map((t) => ({ value: t.id, label: t.name }))] },
          ],
          [
            { name: 'guests', label: 'Guests', type: 'number', value: o.guests ?? '' },
            { name: 'label', label: 'Name or note', value: o.label ?? '', placeholder: 'e.g. customer name', max: 60 },
          ],
        ],
        extraBody: [custRow, h('p', { class: 'muted small' }, 'To join a table that already has a bill, use Split → Move to another table, or More → Merge bills.')],
        onSubmit: async (v) => {
          S.order = await api('PATCH', `/api/orders/${o.id}`, {
            type: v.type,
            table_id: v.table_id ? Number(v.table_id) : null,
            guests: v.guests,
            label: v.label,
            customer_id: customer?.id ?? null,
          });
          renderTicket();
        },
      });
    });
  }

  function moreMenu() {
    const o = S.order;
    if (!o) return;
    const kitchenItems = o.items.filter((i) => i.status === 'sent' && i.kitchen);
    const act = (iconName, label, sub, fn, cls = '') =>
      h('button', { class: cls, onclick: () => { m.close(); fn(); } }, icon(iconName, 20), h('span', { class: 'txt' }, label, sub && h('small', {}, sub)));
    const m = modal({
      title: `${orderTitle(o)} · #${o.id}`,
      size: 'narrow',
      body: [h('div', { class: 'action-list' },
        act('percent', o.discount_cents ? 'Change discount' : 'Add a discount', 'Percentage or fixed amount; needs a manager', discount),
        o.discount_type && act('x', 'Remove discount', null, () => run(async () => {
          S.order = await withApproval('POST', `/api/orders/${o.id}/discount`, { type: null });
          renderTicket();
        })),
        o.service_cents > 0 && act('heart', `Remove ${(store.settings.service_charge_label || 'service charge').toLowerCase()}`, `Takes ${money(o.service_cents)} off; needs a manager`, removeService),
        o.service_waived_by && act('heart', `Add ${(store.settings.service_charge_label || 'service charge').toLowerCase()} back`, `Removed by ${o.service_waived_by_name || 'a manager'}`, () => run(async () => {
          S.order = await api('POST', `/api/orders/${o.id}/service`, { waive: false });
          renderTicket();
        })),
        act('edit', 'Details & move table', 'Guests, name, customer, table', editDetails),
        act('merge', 'Merge bills', 'Pull another open bill into this one', () => run(async () => {
          const r = await mergeDialog(o);
          if (r) {
            S.order = r;
            renderTicket();
            toast('Bills merged', 'ok');
          }
        })),
        kitchenItems.length > 0 && act('printer', 'Reprint kitchen ticket', null, () => printHtml(kitchenTicketHtml(o, kitchenItems))),
        act('trash', o.items.length || o.payments.length ? 'Void order' : 'Discard empty order', 'Cancel the whole bill', voidOrder, 'danger'),
      )],
    });
  }

  function removeService() {
    const o = S.order;
    formModal({
      title: `Remove ${(store.settings.service_charge_label || 'service charge').toLowerCase()}?`,
      size: 'narrow',
      fields: [{ name: 'reason', label: 'Reason', suggestions: ['Slow service', 'Complaint', 'Regular customer', 'Staff meal'] }],
      extraBody: [h('p', { class: 'muted small', style: { margin: 0 } }, `This takes ${money(o.service_cents)} off the bill. It needs a manager and is recorded in the audit log.`)],
      submitLabel: 'Remove it',
      onSubmit: async (v) => {
        S.order = await withApproval('POST', `/api/orders/${o.id}/service`, { waive: true, reason: v.reason });
        renderTicket();
      },
    });
  }

  function discount() {
    const o = S.order;
    formModal({
      title: 'Discount',
      size: 'narrow',
      fields: [
        { name: 'type', label: 'Type', type: 'select', value: o.discount_type || 'percent',
          options: [{ value: 'percent', label: 'Percentage (%)' }, { value: 'amount', label: `Fixed amount (${store.settings.currency})` }] },
        { name: 'value', label: 'Value', type: 'number', required: true,
          value: o.discount_type === 'amount' ? centsToInput(o.discount_value) : o.discount_value || '' },
        { name: 'reason', label: 'Reason', required: true, value: o.discount_reason || '', suggestions: ['Staff meal', 'Regular customer', 'Complaint', 'Promotion', 'Manager’s guest'] },
      ],
      submitLabel: 'Apply discount',
      onSubmit: async (v) => {
        const value = v.type === 'amount' ? Math.round(v.value * 100) : v.value;
        S.order = await withApproval('POST', `/api/orders/${o.id}/discount`, { type: v.type, value, reason: v.reason });
        renderTicket();
      },
    });
  }

  function voidOrder() {
    const o = S.order;
    if (!o.items.length && !o.payments.length) {
      return run(async () => {
        await api('DELETE', `/api/orders/${o.id}`);
        await showFloor();
      });
    }
    formModal({
      title: `Void order #${o.id}?`,
      size: 'narrow',
      fields: [{ name: 'reason', label: 'Reason', required: true, suggestions: ['Customer left', 'Opened by mistake', 'Duplicate order'] }],
      extraBody: [h('p', { class: 'muted small' }, 'The whole bill is cancelled. This needs a manager.')],
      submitLabel: 'Void order',
      onSubmit: async (v) => {
        await withApproval('POST', `/api/orders/${o.id}/void`, { reason: v.reason });
        toast(`Order #${o.id} voided`);
        run(showFloor);
      },
    });
  }

  function pay() {
    if (!S.order) return;
    run(async () => {
      const o = S.order;
      if (!o.items.some((i) => i.status !== 'void')) return;
      if (o.balance_cents <= 0) {
        S.order = await api('POST', `/api/orders/${o.id}/close`);
        return finished(S.order, 0);
      }
      openPayModal(o, {
        onUpdate: (order) => {
          S.order = order;
          renderTicket();
        },
        onPaid: (order, change) => finished(order, change),
        onShiftOpened: (s) => (S.boot.shift = s),
      });
    });
  }

  function finished(order, change) {
    if (store.settings.auto_print_receipt === '1') printHtml(receiptHtml(order));
    const m = modal({
      title: `${orderTitle(order)} · paid`,
      size: 'narrow',
      autofocus: false,
      body: [
        h('div', { class: 'done-box' },
          change > 0
            ? [h('div', { class: 'muted strong' }, 'Give change'), h('div', { class: 'big' }, fig(change))]
            : [h('div', { class: 'tick' }, icon('check', 34)), h('div', { class: 'strong' }, `${money(order.total_cents)} received`)],
          order.tip_cents > 0 && h('div', { class: 'tip-thanks' }, icon('heart', 15), `${money(order.tip_cents)} tip for ${order.user_name || 'the team'}`),
        ),
      ],
      footer: [
        btn(store.settings.auto_print_receipt === '1' ? 'Print again' : 'Print receipt', 'printer', { onclick: () => printHtml(receiptHtml(order)) }),
        h('button', { class: 'primary', onclick: () => m.close() }, 'Done'),
      ],
      onClose: () => run(showFloor),
    });
  }

  // ---- Keyboard ---------------------------------------------------------------

  function onKey(e) {
    if (!alive || S.mode !== 'order') return;
    if (document.querySelector('.overlay')) return;
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.key === 'F2') { e.preventDefault(); send(); return; }
    if (e.key === 'F3') { e.preventDefault(); printBill(); return; }
    if (e.key === 'F4') { e.preventDefault(); pay(); return; }
    if (e.key === 'F6') { e.preventDefault(); split(); return; }
    if (typing) return;
    if (/^\d$/.test(e.key)) {
      S.mult = (S.mult + e.key).replace(/^0+/, '').slice(0, 3);
      renderMult();
    } else if (e.key === 'Backspace' && S.mult) {
      S.mult = S.mult.slice(0, -1);
      renderMult();
    } else if (e.key === '/') {
      e.preventDefault();
      searchInput?.focus();
    } else if (e.key === '?') {
      showShortcuts();
    } else if (e.key === 'Escape') {
      if (S.mult) {
        S.mult = '';
        renderMult();
      } else run(backToFloor);
    }
  }
  document.addEventListener('keydown', onKey);

  // ---- Boot -------------------------------------------------------------------

  (async () => {
    try {
      S.boot = await api('GET', '/api/bootstrap');
      store.settings = S.boot.settings;
      if (arg && /^\d+$/.test(arg)) {
        history.replaceState(null, '', '#/pos');
        await openOrder(Number(arg));
      } else {
        await showFloor();
      }
    } catch (e) {
      showError(e);
    }
    timer = setInterval(() => {
      if (alive && S.mode === 'floor' && !document.querySelector('.overlay')) loadFloor().catch(() => {});
      if (alive && S.mode === 'order' && gridEl?.isConnected && dealSignature() !== dealSig) renderGrid();
    }, 8000);
  })();

  return () => {
    alive = false;
    clearInterval(timer);
    document.removeEventListener('keydown', onKey);
  };
}
