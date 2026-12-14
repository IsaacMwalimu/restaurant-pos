// Kitchen display: tickets sent from the tills, oldest first. Auto-refreshes.
import { api } from '../api.js';
import { h, mount, showError, elapsed, minutesSince, orderTitle, icon, pageHead, emptyState, btn } from '../ui.js';

export default function kitchenView(root) {
  const grid = h('div', { class: 'kds' });
  const allDayEl = h('div', { class: 'allday' });
  const sub = h('span', {});
  let timer = null;
  let lastCount = null;

  mount(root, h('div', { class: 'page wide' },
    pageHead('Kitchen', sub, h('span', { class: 'legend-row' },
      h('span', {}, h('i', { style: { background: 'var(--basil)' } }), 'Under 10 min'),
      h('span', {}, h('i', { style: { background: 'var(--saffron)' } }), '10–20 min'),
      h('span', {}, h('i', { style: { background: 'var(--chili)' } }), 'Over 20 min'))),
    allDayEl,
    grid,
  ));

  async function load() {
    try {
      render(await api('GET', '/api/kitchen'));
    } catch (e) {
      showError(e);
    }
  }

  function chime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.15, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.5);
    } catch {}
  }

  function render(list) {
    if (lastCount !== null && list.length > lastCount) chime();
    lastCount = list.length;
    sub.textContent = `${list.length} ticket${list.length === 1 ? '' : 's'} waiting · tap an item when it’s ready, or bump the whole ticket`;
    // "All day": how many of each dish are waiting across every ticket, so the line can batch-cook.
    const allDay = new Map();
    for (const o of list) for (const i of o.items) allDay.set(i.name, (allDay.get(i.name) || 0) + i.qty);
    mount(allDayEl, allDay.size
      ? [h('span', { class: 'lbl' }, 'All day'), [...allDay].sort((a, b) => b[1] - a[1]).map(([n, q]) => h('span', { class: 'chip' }, h('b', {}, q), n))]
      : null);
    mount(grid, list.length
      ? list.map(card)
      : h('div', { class: 'card', style: { gridColumn: '1 / -1' } }, emptyState('check', 'All caught up — no tickets waiting.')));
  }

  function card(o) {
    const mins = minutesSince(o.first_sent_at);
    const cls = mins >= 20 ? 'late' : mins >= 10 ? 'warm' : '';
    return h('div', { class: `kds-card ${cls}` },
      h('header', {},
        h('span', { class: 't' }, orderTitle(o)),
        h('span', { class: 'time' }, elapsed(o.first_sent_at)),
      ),
      h('div', { class: 'who' }, `#${o.id} · ${o.user_name || ''}${o.type === 'takeaway' ? ' · takeaway' : ''}`),
      h('ul', {},
        o.items.map((i) =>
          h('li', { title: 'Mark this item ready', onclick: () => bump(o.id, i.id) },
            h('b', {}, `${i.qty}×`),
            h('span', {}, i.name,
              i.modifiers?.length > 0 && h('span', { class: 'mods' }, i.modifiers.map((m) => m.name).join(', ')),
              i.note && h('span', { class: 'note' }, i.note)),
          ),
        ),
      ),
      h('footer', {}, btn('Ready — bump ticket', 'check', { class: 'block', onclick: () => bump(o.id) })),
    );
  }

  async function bump(orderId, itemId) {
    try {
      await api('POST', `/api/kitchen/${orderId}/bump`, itemId ? { item_id: itemId } : {});
      load();
    } catch (e) {
      showError(e);
    }
  }

  load();
  timer = setInterval(load, 5000);
  return () => clearInterval(timer);
}

export { icon };
