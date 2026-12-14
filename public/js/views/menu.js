// Menu management: categories, items (emoji, photo, favourite), option groups and recipes, deals.
import { api } from '../api.js';
import { store } from '../store.js';
import { h, mount, amount, money, modal, formModal, toast, showError, icon, pageHead, emptyState, btn, centsToInput, parseMoney, confirmDialog, closeAllModals, fieldEl } from '../ui.js';
import { isRunning, whenLabel, DAY_NAMES } from '../deals.js';

const PALETTE = ['#d9480f', '#c2255c', '#e67700', '#795548', '#1971c2', '#9c36b5', '#2b8a3e', '#0c8599', '#5f3dc4', '#495057'];
const EMOJI = ['🍔', '🍟', '🍕', '🌭', '🥪', '🌯', '🍗', '🍖', '🥩', '🐟', '🐠', '🦐', '🍛', '🍚', '🍝', '🍜', '🍲', '🥘', '🥗', '🥙',
  '🫓', '🍳', '🥚', '🥞', '🧇', '🥐', '🍞', '🧀', '🌽', '🥔', '🍠', '🥬', '🫘', '🍌', '🍉', '🥭', '🍍', '🍰', '🎂', '🍩',
  '🍪', '🍨', '🍦', '🧁', '☕', '🫖', '🍵', '🥤', '🧃', '🥛', '💧', '🍺', '🍷', '🥂', '🍹', '🧉', '🍫', '🥜', '🌶️', '⭐'];

/** Shrinks a photo in the browser (max 480px, JPEG) so uploads stay small. */
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const max = 480;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error('That file is not an image this browser can read'));
    img.src = URL.createObjectURL(file);
  });
}

export default function menuView(root) {
  let data = { categories: [], items: [], modifier_groups: [], promotions: [] };
  let stock = [];
  let tab = 'items';
  let filterCat = 'all';
  let showInactive = false;
  let query = '';
  const tabsEl = h('div', { class: 'tabs' });
  const body = h('div', {});
  const actions = h('div', { class: 'row' });

  mount(root, h('div', { class: 'page' },
    pageHead('Menu', 'Dishes, prices, options and the stock each portion uses', actions),
    tabsEl, body,
  ));

  async function load() {
    try {
      [data, stock] = await Promise.all([api('GET', '/api/menu'), api('GET', '/api/stock')]);
      render();
    } catch (e) {
      showError(e);
    }
  }

  function render() {
    const running = data.promotions.filter((p) => isRunning(p)).length;
    mount(tabsEl, [
      ['items', `Items (${data.items.length})`],
      ['options', `Option groups (${data.modifier_groups.length})`],
      ['deals', h('span', {}, `Deals & happy hour (${data.promotions.length})`, running > 0 && h('span', { class: 'live-dot', title: `${running} running now` }))],
    ].map(([k, l]) =>
      h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; render(); } }, l)));
    if (tab === 'items') {
      mount(actions,
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: showInactive, onchange: (e) => { showInactive = e.target.checked; renderItems(); } }), 'Show hidden'),
        btn('New item', 'plus', { class: 'primary', onclick: () => editItem() }));
      const catsEl = h('div', { class: 'card' });
      const itemsEl = h('div', { class: 'stack' });
      mount(body, h('div', { class: 'split' }, catsEl, itemsEl));
      renderCats(catsEl);
      itemsHost = itemsEl;
      renderItems();
    } else if (tab === 'options') {
      mount(actions, btn('New option group', 'plus', { class: 'primary', onclick: () => editGroup() }));
      renderGroups();
    } else {
      mount(actions, btn('New deal', 'plus', { class: 'primary', onclick: () => editDeal() }));
      renderDeals();
    }
  }

  let itemsHost = null;

  function renderCats(el) {
    const opt = (key, label, color, count, cat) =>
      h('div', { class: `opt${filterCat === key ? ' on' : ''}`, onclick: () => { filterCat = key; render(); } },
        color ? h('span', { class: 'swatch', style: { background: color } }) : icon(key === 'fav' ? 'star' : 'layers', 16),
        h('span', { style: { flex: 1, opacity: cat && !cat.active ? 0.5 : 1, fontWeight: 650 } }, label),
        h('span', { class: 'muted small' }, count),
        cat && h('button', { class: 'sm ghost icon-only', title: 'Edit category', onclick: (e) => { e.stopPropagation(); editCategory(cat); } }, icon('edit', 15)),
      );
    mount(el,
      h('div', { class: 'card-head' }, h('h3', {}, 'Categories'), h('span', { class: 'spacer' }), btn('Add', 'plus', { class: 'sm', onclick: () => editCategory() })),
      h('div', { class: 'pick-list', style: { border: 0, borderTop: '1px solid var(--line)', borderRadius: 0, maxHeight: 'none' } },
        opt('all', 'All items', null, data.items.length),
        opt('fav', 'Favourites', null, data.items.filter((i) => i.favourite).length),
        data.categories.map((c) => opt(c.id, c.name, c.color, data.items.filter((i) => i.category_id === c.id).length, c)),
        data.items.some((i) => !i.category_id) && opt('none', 'No category', null, data.items.filter((i) => !i.category_id).length),
      ),
    );
  }

  const foodCost = (it) => it.recipe.reduce((s, r) => s + r.qty * r.cost_cents, 0);

  function renderItems() {
    if (!itemsHost) return;
    const q = query.toLowerCase();
    const rows = data.items.filter((i) =>
      (showInactive || i.active) &&
      (!q || i.name.toLowerCase().includes(q)) &&
      (filterCat === 'all' || (filterCat === 'fav' ? i.favourite : filterCat === 'none' ? !i.category_id : i.category_id === filterCat)));
    const groupName = new Map(data.modifier_groups.map((g) => [g.id, g.name]));
    mount(itemsHost,
      h('label', { class: 'search', style: { maxWidth: '360px' } }, icon('search', 18),
        h('input', { type: 'search', placeholder: 'Find an item', value: query, oninput: (e) => { query = e.target.value; renderItems(); setTimeout(() => itemsHost.querySelector('input')?.focus(), 0); } })),
      h('div', { class: 'card table-wrap' }, rows.length
        ? h('table', { class: 'data' },
            h('thead', {}, h('tr', {},
              h('th', {}, 'Item'), h('th', { class: 'num' }, 'Price'), h('th', { class: 'num' }, 'Food cost'), h('th', {}, 'Options'), h('th', {}, ''))),
            h('tbody', {}, rows.map((it) => {
              const cost = foodCost(it);
              const pct = it.price_cents ? Math.round((cost / it.price_cents) * 100) : 0;
              return h('tr', { class: `clickable${it.active ? '' : ' inactive'}`, onclick: () => editItem(it) },
                h('td', {}, h('div', { class: 'row nowrap' },
                  h('span', { style: { width: '40px', height: '40px', borderRadius: '10px', background: 'var(--surface-3)', display: 'grid', placeItems: 'center', fontSize: '1.4rem', overflow: 'hidden', flexShrink: 0 } },
                    it.image ? h('img', { src: `/uploads/${it.image}`, alt: '', style: { width: '100%', height: '100%', objectFit: 'cover' } }) : it.icon || ''),
                  h('div', {},
                    h('div', { class: 'strong' }, it.name, !!it.favourite && h('span', { style: { color: 'var(--saffron)', marginLeft: '6px' } }, '★')),
                    h('div', { class: 'small muted' }, [it.category_name || 'No category', !it.kitchen && 'served at counter'].filter(Boolean).join(' · '))))),
                h('td', { class: 'num strong' }, amount(it.price_cents)),
                h('td', { class: 'num' }, it.recipe.length
                  ? [amount(Math.round(cost)), h('div', { class: `small ${pct > 40 ? 'warn-text' : 'muted'}` }, `${pct}% of price`)]
                  : h('span', { class: 'faint small' }, 'No recipe')),
                h('td', { class: 'small muted' }, it.group_ids.map((g) => groupName.get(g)).filter(Boolean).join(', ')),
                h('td', {},
                  !it.active && h('span', { class: 'badge' }, 'Hidden'),
                  it.active && it.stock_state === 'out' && h('span', { class: 'badge danger' }, 'Out'),
                  it.active && it.stock_state === 'low' && h('span', { class: 'badge warn' }, 'Low')),
              );
            })))
        : emptyState('book', 'No items here yet.', btn('New item', 'plus', { class: 'primary', onclick: () => editItem() }))),
    );
  }

  async function editCategory(c) {
    const r = await formModal({
      title: c ? `Edit ${c.name}` : 'New category',
      size: 'narrow',
      fields: [
        { name: 'name', label: 'Name', required: true, value: c?.name, max: 40 },
        [
          { name: 'color', label: 'Colour', type: 'color', value: c?.color || PALETTE[data.categories.length % PALETTE.length] },
          { name: 'sort', label: 'Order', type: 'number', value: c?.sort ?? data.categories.length },
        ],
        { name: 'active', label: 'Show on the till', type: 'checkbox', value: c ? c.active : 1 },
      ],
      onSubmit: (v) => (c ? api('PATCH', `/api/menu/categories/${c.id}`, v) : api('POST', '/api/menu/categories', v)),
    });
    if (r) load();
  }

  async function editItem(it) {
    let recipe = (it?.recipe || []).map((r) => ({ stock_item_id: r.stock_item_id, qty: r.qty }));
    let groupIds = [...(it?.group_ids || [])];
    let iconChar = it?.icon || '';
    let photo = it?.image || null;
    let newPhoto = null; // data URL waiting to be uploaded
    let removePhoto = false;
    const activeStock = stock.filter((s) => s.active || recipe.some((r) => r.stock_item_id === s.id));

    // Picture: emoji or photo
    const picBox = h('div', { class: 'stack', style: { gap: '10px' } });
    const fileInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        newPhoto = await resizeImage(f);
        removePhoto = false;
        renderPic();
      } catch (err) {
        toast(err.message, 'error');
      }
    } });
    function renderPic() {
      const src = newPhoto || (photo && !removePhoto ? `/uploads/${photo}` : null);
      mount(picBox,
        src
          ? h('div', { class: 'row nowrap', style: { alignItems: 'flex-start' } },
              h('img', { src, class: 'photo-preview', style: { maxWidth: '220px' } }),
              h('div', { class: 'stack', style: { gap: '6px' } },
                btn('Replace photo', 'upload', { type: 'button', class: 'sm', onclick: () => fileInput.click() }),
                btn('Remove photo', 'trash', { type: 'button', class: 'sm danger', onclick: () => { newPhoto = null; removePhoto = true; renderPic(); } })))
          : h('div', { class: 'drop', onclick: () => fileInput.click() }, icon('image', 26), 'Add a photo (optional) — or pick an emoji below'),
        h('div', { class: 'emoji-grid' }, EMOJI.map((e) =>
          h('button', { type: 'button', class: iconChar === e ? 'on' : '', onclick: () => { iconChar = iconChar === e ? '' : e; renderPic(); } }, e))),
        fileInput,
      );
    }
    renderPic();

    // Option groups
    const groupBox = h('div', { class: 'stack', style: { gap: '6px' } });
    function renderGroupsPick() {
      mount(groupBox, data.modifier_groups.length
        ? data.modifier_groups.map((g) =>
            h('label', { class: 'check' },
              h('input', { type: 'checkbox', checked: groupIds.includes(g.id), onchange: (e) => {
                groupIds = e.target.checked ? [...groupIds, g.id] : groupIds.filter((x) => x !== g.id);
              } }),
              h('span', {}, g.name, h('span', { class: 'muted small' }, ` — ${g.modifiers.map((m) => m.name).join(', ')}`))))
        : h('p', { class: 'muted small' }, 'No option groups yet. Create them on the Option groups tab (e.g. Size, Extras).'));
    }
    renderGroupsPick();

    // Recipe
    const recipeBox = h('div', { class: 'stack', style: { gap: '8px' } });
    const costEl = h('div', { class: 'small muted strong' });
    function renderRecipe() {
      mount(recipeBox,
        recipe.length === 0 && h('div', { class: 'small muted' }, 'No ingredients linked, so stock won’t be deducted for this item.'),
        recipe.map((line, idx) => {
          const s = stock.find((x) => x.id === line.stock_item_id);
          return h('div', { class: 'row nowrap' },
            h('select', { style: { flex: 2 }, onchange: (e) => { line.stock_item_id = Number(e.target.value); renderRecipe(); } },
              activeStock.map((x) => h('option', { value: x.id, selected: x.id === line.stock_item_id }, `${x.name} (${x.unit})`))),
            h('input', { style: { flex: 1, minWidth: '70px' }, inputmode: 'decimal', value: line.qty, placeholder: 'Qty', oninput: (e) => { line.qty = e.target.value; updateCost(); } }),
            h('span', { class: 'small muted', style: { width: '52px' } }, s?.unit || ''),
            h('button', { type: 'button', class: 'sm ghost icon-only', onclick: () => { recipe.splice(idx, 1); renderRecipe(); } }, icon('x', 16)),
          );
        }),
        activeStock.length
          ? h('div', { class: 'row' },
              h('button', { type: 'button', class: 'sm', onclick: () => {
                const unused = activeStock.find((x) => !recipe.some((r) => r.stock_item_id === x.id));
                if (unused) { recipe.push({ stock_item_id: unused.id, qty: 1 }); renderRecipe(); }
              } }, icon('plus', 16), 'Add ingredient'),
              h('span', { class: 'spacer' }), costEl)
          : h('div', { class: 'small muted' }, 'Add stock items under Stock to link ingredients.'),
      );
      updateCost();
    }
    function updateCost() {
      const cost = recipe.reduce((sum, l) => sum + (Number(l.qty) || 0) * (stock.find((x) => x.id === l.stock_item_id)?.cost_cents || 0), 0);
      costEl.textContent = recipe.length ? `Food cost ≈ ${money(Math.round(cost))} per portion` : '';
    }
    renderRecipe();

    const section = (title, ...kids) => h('div', { class: 'field' }, h('span', {}, title), ...kids);
    const r = await formModal({
      title: it ? `Edit ${it.name}` : 'New menu item',
      size: 'wide',
      fields: [
        [
          { name: 'name', label: 'Name', required: true, value: it?.name, max: 60 },
          { name: 'price_cents', label: `Price (${store.settings.currency})`, type: 'money', required: true, value: it?.price_cents },
        ],
        [
          { name: 'category_id', label: 'Category', type: 'select', value: it?.category_id ?? (typeof filterCat === 'number' ? filterCat : ''),
            options: [{ value: '', label: '— None —' }, ...data.categories.map((c) => ({ value: c.id, label: c.name }))] },
          { name: 'sort', label: 'Order in category', type: 'number', value: it?.sort ?? 0 },
        ],
        { name: 'favourite', label: 'Show in Favourites on the till', type: 'checkbox', value: it ? it.favourite : 0 },
        { name: 'kitchen', label: 'Send to the kitchen (untick for drinks served at the counter)', type: 'checkbox', value: it ? it.kitchen : 1 },
        { name: 'active', label: 'Show on the till', type: 'checkbox', value: it ? it.active : 1 },
      ],
      extraBody: [
        section('Picture', picBox),
        section('Options customers choose from', groupBox),
        section('Recipe — stock used per portion', recipeBox),
      ],
      onSubmit: async (v) => {
        const lines = recipe.map((l) => {
          const qty = Number(l.qty);
          if (!(qty > 0)) throw new Error('Each ingredient needs a quantity above 0');
          return { stock_item_id: l.stock_item_id, qty };
        });
        const payload = { ...v, category_id: v.category_id ? Number(v.category_id) : null, recipe: lines, group_ids: groupIds, icon: iconChar || null };
        const res = it ? await api('PATCH', `/api/menu/items/${it.id}`, payload) : await api('POST', '/api/menu/items', payload);
        const id = it?.id ?? res.id;
        if (newPhoto) await api('POST', `/api/menu/items/${id}/image`, { data_url: newPhoto });
        else if (removePhoto && photo) await api('DELETE', `/api/menu/items/${id}/image`);
        return res;
      },
    });
    if (r) {
      toast('Saved', 'ok');
      load();
    }
  }

  // ---- Option groups ----

  function ruleLabel(g) {
    if (g.min_select === 1 && g.max_select === 1) return 'Required, pick 1';
    if (g.max_select === 0) return g.min_select ? `At least ${g.min_select}` : 'Optional, any number';
    return `${g.min_select ? `${g.min_select} to ` : 'Up to '}${g.max_select}`;
  }

  function renderGroups() {
    const usedBy = (gid) => data.items.filter((i) => i.group_ids.includes(gid));
    mount(body, data.modifier_groups.length
      ? h('div', { class: 'report-grid' }, data.modifier_groups.map((g) =>
          h('div', { class: 'card', style: { opacity: g.active ? 1 : 0.6 } },
            h('div', { class: 'card-head' },
              h('div', {}, h('h3', {}, g.name), h('div', { class: 'sub' }, ruleLabel(g))),
              h('span', { class: 'spacer' }),
              btn('Edit', 'edit', { class: 'sm', onclick: () => editGroup(g) })),
            h('table', { class: 'data' }, h('tbody', {}, g.modifiers.map((m) =>
              h('tr', { class: m.active ? '' : 'inactive' },
                h('td', {}, m.name,
                  m.recipe?.length > 0 && h('div', { class: 'small muted ico-line' }, icon('package', 12),
                    m.recipe.map((r) => `${r.qty > 0 ? '' : 'saves '}${Math.abs(r.qty)} ${r.unit} ${r.name}`).join(', '))),
                h('td', { class: 'num' }, m.price_cents ? `${m.price_cents > 0 ? '+' : '−'}${amount(Math.abs(m.price_cents))}` : 'free'))))),
            h('div', { class: 'card-pad small muted' }, usedBy(g.id).length ? `Used by ${usedBy(g.id).map((i) => i.name).join(', ')}` : 'Not used by any item yet — tick it in an item’s options.'),
          )))
      : h('div', { class: 'card' }, emptyState('sliders', 'Option groups let staff pick sizes, extras or preferences, with optional extra charges.',
          btn('New option group', 'plus', { class: 'primary', onclick: () => editGroup() }))));
  }

  async function editGroup(g) {
    let mods = (g?.modifiers || [{ name: '', price_cents: 0, active: 1 }]).map((m) => ({
      ...m, price: centsToInput(m.price_cents), recipe: (m.recipe || []).map((r) => ({ stock_item_id: r.stock_item_id, qty: r.qty })), open: false,
    }));
    const activeStock = stock.filter((x) => x.active || mods.some((m) => m.recipe.some((r) => r.stock_item_id === x.id)));
    const box = h('div', { class: 'stack', style: { gap: '8px' } });
    function ingredients(m) {
      return h('div', { class: 'opt-recipe' },
        m.recipe.map((line, idx) => {
          const st = stock.find((x) => x.id === line.stock_item_id);
          return h('div', { class: 'row nowrap' },
            h('select', { style: { flex: 2 }, onchange: (e) => { line.stock_item_id = Number(e.target.value); renderMods(); } },
              activeStock.map((x) => h('option', { value: x.id, selected: x.id === line.stock_item_id }, `${x.name} (${x.unit})`))),
            h('input', { style: { flex: 1, minWidth: '70px' }, inputmode: 'decimal', value: line.qty, placeholder: 'Qty', oninput: (e) => (line.qty = e.target.value) }),
            h('span', { class: 'small muted', style: { width: '48px' } }, st?.unit || ''),
            h('button', { type: 'button', class: 'sm ghost icon-only', onclick: () => { m.recipe.splice(idx, 1); renderMods(); } }, icon('x', 16)));
        }),
        activeStock.length
          ? h('div', { class: 'row' },
              h('button', { type: 'button', class: 'sm', onclick: () => {
                const unused = activeStock.find((x) => !m.recipe.some((r) => r.stock_item_id === x.id));
                if (unused) { m.recipe.push({ stock_item_id: unused.id, qty: 1 }); renderMods(); }
              } }, icon('plus', 16), 'Add ingredient'),
              h('span', { class: 'small muted' }, 'Per portion, on top of the item’s own recipe. Use a minus number when the option uses less (e.g. No milk −0.15).'))
          : h('div', { class: 'small muted' }, 'Add stock items under Stock first.'),
      );
    }
    function renderMods() {
      mount(box,
        mods.map((m, i) => h('div', { class: 'opt-edit' },
          h('div', { class: 'row nowrap' },
            h('input', { style: { flex: 2 }, value: m.name, placeholder: 'Option name, e.g. Large', oninput: (e) => (m.name = e.target.value) }),
            h('input', { style: { flex: 1, minWidth: '90px' }, inputmode: 'decimal', value: m.price, placeholder: 'Extra charge', oninput: (e) => (m.price = e.target.value) }),
            h('button', { type: 'button', class: `sm ${m.recipe.length ? '' : 'ghost'}`, title: 'Stock this option uses', onclick: () => { m.open = !m.open; renderMods(); } },
              icon('package', 15), m.recipe.length ? `${m.recipe.length}` : 'Stock'),
            h('button', { type: 'button', class: 'sm ghost icon-only', title: 'Remove', onclick: () => { mods.splice(i, 1); renderMods(); } }, icon('x', 16))),
          m.open && ingredients(m))),
        h('button', { type: 'button', class: 'sm', style: { alignSelf: 'flex-start' }, onclick: () => { mods.push({ name: '', price: '', active: 1, recipe: [], open: false }); renderMods(); } }, icon('plus', 16), 'Add option'),
      );
    }
    renderMods();
    const r = await formModal({
      title: g ? `Edit ${g.name}` : 'New option group',
      fields: [
        { name: 'name', label: 'Group name', required: true, value: g?.name, placeholder: 'e.g. Size, Extras, Doneness' },
        [
          { name: 'min_select', label: 'Must choose at least', type: 'number', value: g?.min_select ?? 0, help: '0 = optional' },
          { name: 'max_select', label: 'Can choose at most', type: 'number', value: g?.max_select ?? 1, help: '0 = no limit' },
        ],
        g && { name: 'active', label: 'Active', type: 'checkbox', value: g.active },
      ].filter(Boolean),
      extraBody: [h('div', { class: 'field' }, h('span', {}, `Options (extra charge in ${store.settings.currency}, can be 0 or negative)`), box)],
      extraFooter: g ? [btn('Delete group', 'trash', { type: 'button', class: 'danger left', onclick: async () => {
        if (!(await confirmDialog(`Delete “${g.name}”? Items using it will no longer ask for it. Past orders keep their options.`, { okLabel: 'Delete', danger: true }))) return;
        try {
          await api('DELETE', `/api/menu/modifier-groups/${g.id}`);
          closeAllModals();
          toast('Option group deleted');
          load();
        } catch (e) {
          showError(e);
        }
      } })] : [],
      onSubmit: (v) => {
        const modifiers = mods.filter((m) => m.name.trim()).map((m) => {
          const p = m.price === '' || m.price == null ? 0 : String(m.price).trim().startsWith('-') ? -parseMoney(String(m.price).trim().slice(1)) : parseMoney(m.price);
          if (Number.isNaN(p)) throw new Error(`Check the price for “${m.name}”`);
          const recipe = m.recipe.map((r) => {
            const qty = Number(String(r.qty).replace('−', '-'));
            if (!Number.isFinite(qty) || qty === 0) throw new Error(`Check the ingredient quantities for “${m.name}”`);
            return { stock_item_id: r.stock_item_id, qty };
          });
          return { id: m.id, name: m.name.trim(), price_cents: p, active: m.active ?? 1, recipe };
        });
        const payload = { ...v, min_select: v.min_select ?? 0, max_select: v.max_select ?? 0, modifiers };
        return g ? api('PATCH', `/api/menu/modifier-groups/${g.id}`, payload) : api('POST', '/api/menu/modifier-groups', payload);
      },
    });
    if (r) {
      toast('Saved', 'ok');
      load();
    }
  }

  // ---- Deals ----

  const dealWhat = (p) =>
    p.kind === 'percent' ? `${p.value}% off` : p.kind === 'price' ? `${money(p.value)} each` : `Buy ${p.buy_qty}, get ${p.free_qty} free`;

  function dealTargets(p) {
    const cats = p.category_ids.map((id) => data.categories.find((c) => c.id === id)?.name).filter(Boolean);
    const items = p.item_ids.map((id) => data.items.find((i) => i.id === id)?.name).filter(Boolean);
    return [...cats.map((c) => `All ${c}`), ...items].join(', ') || 'Nothing selected';
  }

  function renderDeals() {
    const now = new Date();
    mount(body, data.promotions.length
      ? h('div', { class: 'stack' },
          h('p', { class: 'muted', style: { margin: '0 0 4px' } }, 'Deals apply automatically on the till while they run. Items keep the deal price they were rung up at, even after the deal ends.'),
          h('div', { class: 'deal-grid' }, data.promotions.map((p) => {
            const live = isRunning(p, now);
            return h('button', { class: `card deal-card${live ? ' live' : ''}${p.active ? '' : ' paused'}`, onclick: () => editDeal(p) },
              h('div', { class: 'deal-top' },
                h('span', { class: 'deal-icon' }, icon(p.kind === 'multibuy' ? 'gift' : 'zap', 20)),
                h('span', { class: `badge ${live ? 'ok' : p.active ? '' : 'warn'}` }, live ? 'Running now' : p.active ? 'Scheduled' : 'Paused')),
              h('div', { class: 'deal-name' }, p.name),
              h('div', { class: 'deal-what' }, dealWhat(p)),
              h('div', { class: 'deal-meta' }, icon('clock', 14), whenLabel(p)),
              h('div', { class: 'deal-meta' }, icon('tag', 14), dealTargets(p)),
            );
          })))
      : h('div', { class: 'card' }, emptyState('zap', 'Set up a happy hour, a lunchtime price or a “buy 2, get 1 free”. Deals switch on and off by themselves.',
          btn('New deal', 'plus', { class: 'primary', onclick: () => editDeal() }))));
  }

  function editDeal(p) {
    const st = {
      kind: p?.kind || 'percent',
      days: new Set(String(p?.days ?? '0123456').split('')),
      cats: new Set(p?.category_ids || []),
      items: new Set(p?.item_ids || []),
      timed: p ? !!p.start_time : true,
      dated: !!(p?.start_date || p?.end_date),
      itemQuery: '',
    };
    const err = h('div', { class: 'form-error hidden' });
    const nameF = fieldEl({ name: 'name', label: 'Name', value: p?.name ?? 'Happy hour', max: 40, placeholder: 'e.g. Happy hour, Lunch deal' });
    const kindBox = h('div', {});
    const valueBox = h('div', {});
    const daysBox = h('div', {});
    const timeBox = h('div', {});
    const dateBox = h('div', {});
    const targetBox = h('div', {});
    const activeF = fieldEl({ name: 'active', label: 'Active (untick to pause the deal)', type: 'checkbox', value: p ? p.active : 1 });
    const inputs = {
      value: h('input', { inputmode: 'decimal', value: p ? (p.kind === 'price' ? centsToInput(p.value) : p.value || '') : 20 }),
      buy: h('input', { inputmode: 'numeric', value: p?.buy_qty || 2 }),
      free: h('input', { inputmode: 'numeric', value: p?.free_qty || 1 }),
      start: h('input', { type: 'time', value: p?.start_time || '17:00' }),
      end: h('input', { type: 'time', value: p?.end_time || '19:00' }),
      from: h('input', { type: 'date', value: p?.start_date || '' }),
      to: h('input', { type: 'date', value: p?.end_date || '' }),
    };
    const lab = (text, input, help) => h('label', { class: 'field' }, h('span', {}, text), input, help && h('small', { class: 'help' }, help));

    function renderKind() {
      mount(kindBox, h('div', { class: 'field' }, h('span', {}, 'Type of deal'),
        h('div', { class: 'kind-pick' }, [
          ['percent', 'percent', 'Percent off', 'e.g. 20% off cocktails'],
          ['price', 'tag', 'Special price', 'e.g. any beer for 250'],
          ['multibuy', 'gift', 'Buy X, get Y free', 'e.g. 2 for 1 burgers'],
        ].map(([k, ic, t, sub]) => h('button', { type: 'button', class: st.kind === k ? 'on' : '', onclick: () => { st.kind = k; renderKind(); } },
          icon(ic, 20), h('span', {}, h('b', {}, t), h('small', {}, sub)))))));
      mount(valueBox, st.kind === 'percent'
        ? lab('Percent off', inputs.value, 'Taken off the item and its options')
        : st.kind === 'price'
          ? lab(`Deal price (${store.settings.currency})`, inputs.value, 'Each item sells at this price; paid options are added on top')
          : h('div', { class: 'grid-2' }, lab('Customer buys', inputs.buy), lab('And gets free', inputs.free, 'The cheapest ones are free')));
    }
    function renderDays() {
      mount(daysBox, h('div', { class: 'field' }, h('span', {}, 'Days'),
        h('div', { class: 'day-pick' },
          [1, 2, 3, 4, 5, 6, 0].map((d) => h('button', { type: 'button', class: st.days.has(String(d)) ? 'on' : '', onclick: () => {
            const k = String(d);
            st.days.has(k) ? st.days.delete(k) : st.days.add(k);
            renderDays();
          } }, DAY_NAMES[d])),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'sm ghost', onclick: () => { st.days = new Set('12345'.split('')); renderDays(); } }, 'Weekdays'),
          h('button', { type: 'button', class: 'sm ghost', onclick: () => { st.days = new Set('0123456'.split('')); renderDays(); } }, 'Every day'))));
    }
    function renderTime() {
      mount(timeBox,
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.timed, onchange: (e) => { st.timed = e.target.checked; renderTime(); } }), 'Only at certain times'),
        st.timed && h('div', { class: 'grid-2' }, lab('From', inputs.start), lab('Until', inputs.end, 'An end before the start runs past midnight')));
      mount(dateBox,
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.dated, onchange: (e) => { st.dated = e.target.checked; renderTime(); } }), 'Only between certain dates'),
        st.dated && h('div', { class: 'grid-2' }, lab('First day', inputs.from), lab('Last day', inputs.to)));
    }
    function renderTargets() {
      const q = st.itemQuery.toLowerCase();
      const items = data.items.filter((i) => i.active && (!q || i.name.toLowerCase().includes(q)));
      mount(targetBox, h('div', { class: 'field' }, h('span', {}, 'Applies to'),
        h('div', { class: 'chip-pick' }, data.categories.filter((c) => c.active).map((c) =>
          h('button', { type: 'button', class: st.cats.has(c.id) ? 'on' : '', style: { '--c': c.color }, onclick: () => {
            st.cats.has(c.id) ? st.cats.delete(c.id) : st.cats.add(c.id);
            renderTargets();
          } }, h('i', {}), `All ${c.name}`))),
        h('input', { type: 'search', placeholder: 'Or pick single items — search', value: st.itemQuery, style: { marginTop: '8px' },
          oninput: (e) => { st.itemQuery = e.target.value; renderTargets(); setTimeout(() => { const el = targetBox.querySelector('input[type=search]'); el?.focus(); el?.setSelectionRange(99, 99); }, 0); } }),
        h('div', { class: 'pick-list', style: { maxHeight: '200px' } }, items.map((i) => {
          const viaCat = st.cats.has(i.category_id);
          return h('label', { class: 'opt', style: { opacity: viaCat ? 0.55 : 1 } },
            h('input', { type: 'checkbox', checked: st.items.has(i.id) || viaCat, disabled: viaCat, onchange: (e) => { e.target.checked ? st.items.add(i.id) : st.items.delete(i.id); } }),
            h('span', { style: { flex: 1 } }, `${i.icon ? `${i.icon} ` : ''}${i.name}`),
            h('span', { class: 'small muted' }, amount(i.price_cents)));
        }))));
    }
    renderKind();
    renderDays();
    renderTime();
    renderTargets();

    const m = modal({
      title: p ? `Edit ${p.name}` : 'New deal',
      size: 'wide',
      body: [h('div', { class: 'stack' }, err, h('div', { class: 'grid-2' }, nameF, valueBox), kindBox, daysBox, timeBox, dateBox, targetBox, activeF)],
      footer: [
        p && btn('Delete', 'trash', { class: 'danger left', onclick: async () => {
          if (!(await confirmDialog(`Delete “${p.name}”? Paid bills keep their deal prices.`, { okLabel: 'Delete', danger: true }))) return;
          try {
            await api('DELETE', `/api/menu/promotions/${p.id}`);
            m.close();
            toast('Deal deleted');
            load();
          } catch (e) {
            showError(e);
          }
        } }),
        h('button', { onclick: () => m.close() }, 'Cancel'),
        h('button', { class: 'primary', onclick: save }, p ? 'Save' : 'Create deal'),
      ],
    });

    async function save() {
      err.classList.add('hidden');
      try {
        const payload = {
          name: nameF.querySelector('input').value,
          kind: st.kind,
          days: [...st.days].join(''),
          start_time: st.timed ? inputs.start.value : null,
          end_time: st.timed ? inputs.end.value : null,
          start_date: st.dated ? inputs.from.value || null : null,
          end_date: st.dated ? inputs.to.value || null : null,
          category_ids: [...st.cats],
          item_ids: [...st.items].filter((id) => !st.cats.has(data.items.find((i) => i.id === id)?.category_id)),
          active: activeF.querySelector('input').checked,
        };
        if (st.kind === 'percent') payload.value = Number(inputs.value.value);
        if (st.kind === 'price') {
          payload.value = parseMoney(inputs.value.value);
          if (Number.isNaN(payload.value)) throw new Error('Enter the deal price');
        }
        if (st.kind === 'multibuy') {
          payload.buy_qty = Number(inputs.buy.value);
          payload.free_qty = Number(inputs.free.value);
        }
        if (p) await api('PATCH', `/api/menu/promotions/${p.id}`, payload);
        else await api('POST', '/api/menu/promotions', payload);
        m.close();
        toast(p ? 'Deal saved' : 'Deal created', 'ok');
        load();
      } catch (e) {
        err.textContent = e.message;
        err.classList.remove('hidden');
        err.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  load();
}

export { modal };
