// Tiny DOM + UI toolkit: element builder, money formatting, modals, toasts, forms, theme.
import { store } from './store.js';
import { icon } from './icons.js';

export { icon };

// ---- Theme ------------------------------------------------------------------

/** 'light' | 'dark' | 'system' — remembered per device. */
export function getTheme() {
  try {
    return localStorage.getItem('pos-theme') || 'system';
  } catch {
    return 'system';
  }
}

export function setTheme(t) {
  try {
    localStorage.setItem('pos-theme', t);
  } catch {}
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  else document.documentElement.removeAttribute('data-theme');
  window.dispatchEvent(new Event('theme-changed'));
}

export const isDark = () => {
  const t = getTheme();
  return t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
};

// ---- Elements ---------------------------------------------------------------

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (sv === null || sv === undefined || sv === '') continue;
          if (sk.startsWith('--')) el.style.setProperty(sk, sv);
          else el.style[sk] = sv;
        }
      }
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'ref') v(el);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function mount(el, ...children) {
  el.replaceChildren();
  append(el, children);
}

// ---- Formatting -------------------------------------------------------------

const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const money = (cents, withCurrency = true) => {
  const s = nf.format((cents || 0) / 100);
  return withCurrency ? `${store.settings.currency || ''} ${s}`.trim() : s;
};

export const amount = (cents) => nf.format((cents || 0) / 100);

/** "1,250.5" → 125050. Returns NaN when not a valid amount. */
export function parseMoney(str) {
  const s = String(str ?? '').replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

export const centsToInput = (c) => (c == null ? '' : (c / 100).toFixed(2).replace(/\.00$/, ''));

export const qtyFmt = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));

export const parseDate = (s) => (s ? new Date(s.replace(' ', 'T')) : null);

export function timeFmt(s) {
  const d = parseDate(s);
  return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}

export function dateTimeFmt(s) {
  const d = parseDate(s);
  return d
    ? d.toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
}

export function minutesSince(s) {
  const d = parseDate(s);
  return d ? Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000)) : 0;
}

export function elapsed(s) {
  const m = minutesSince(s);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const todayStr = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const methodLabel = (m) =>
  ({ cash: 'Cash', card: 'Card', mobile: store.settings.mobile_money_label || 'Mobile money', account: 'On account' })[m] || m;

export const orderTitle = (o) =>
  o.type === 'dine_in' ? `${o.table_name || 'Table'}` : `Takeaway${o.label ? ` · ${o.label}` : ''}`;

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---- Toasts -----------------------------------------------------------------

let toastBox;
export function toast(msg, kind = '') {
  if (!toastBox) {
    toastBox = h('div', { class: 'toasts' });
    document.body.append(toastBox);
  }
  const t = h('div', { class: `toast ${kind}` },
    kind === 'ok' && icon('check', 18), kind === 'error' && icon('alert', 18), msg);
  toastBox.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 4500 : 2500);
}

export function showError(err) {
  if (err?.cancelled) return;
  toast(err?.message || String(err), 'error');
}

// ---- Modals -----------------------------------------------------------------

const openModals = [];

/**
 * modal({ title, body, footer, size, onClose }) → { el, body, foot, close }
 * body/footer can be nodes or arrays of nodes.
 */
export function modal({ title, body = [], footer = [], size = '', onClose, dismissable = true, autofocus = true }) {
  const bodyEl = h('div', { class: 'modal-body' }, body);
  const footEl = h('div', { class: 'modal-foot' }, footer);
  if (!footer.flat(Infinity).filter(Boolean).length) footEl.classList.add('hidden');
  const closeBtn = dismissable && h('button', { class: 'ghost sm icon-only', 'aria-label': 'Close', onclick: () => close() }, icon('x', 18));
  const box = h('div', { class: `modal ${size}`, role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'modal-head' }, h('h3', {}, title), closeBtn),
    bodyEl,
    footEl,
  );
  const overlay = h('div', { class: 'overlay' }, box);
  if (dismissable) {
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close();
    });
  }
  let closed = false;
  function close(result) {
    if (closed) return;
    closed = true;
    overlay.remove();
    const i = openModals.indexOf(api);
    if (i >= 0) openModals.splice(i, 1);
    onClose?.(result);
  }
  const api = { el: box, body: bodyEl, foot: footEl, close, dismissable };
  openModals.push(api);
  document.body.append(overlay);
  if (autofocus) setTimeout(() => box.querySelector('input:not([type=checkbox]):not([type=file]), select, textarea')?.focus(), 30);
  return api;
}

// ---- Small building blocks ----------------------------------------------------

export function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' },
    h('div', { class: 'titles' }, h('h1', {}, title), sub && h('div', { class: 'sub' }, sub)),
    actions,
  );
}

export function emptyState(iconName, text, action) {
  return h('div', { class: 'empty' }, icon(iconName, 32), h('div', {}, text), action);
}

export const btn = (label, iconName, attrs = {}) => h('button', attrs, iconName && icon(iconName, 18), label);

export function searchBox(attrs) {
  return h('label', { class: 'search' }, icon('search', 18), h('input', { type: 'search', ...attrs }));
}

export function stat(label, value, sub, extra) {
  return h('div', { class: 'card stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub && h('div', { class: 'sub' }, sub), extra);
}

export function delta(now, before, { goodWhenUp = true } = {}) {
  if (!before) return null;
  const pct = Math.round(((now - before) / before) * 100);
  const up = pct >= 0;
  return h('span', { class: `delta ${up === goodWhenUp ? 'up' : 'down'}` }, icon(up ? 'arrowUp' : 'arrowDown', 13), `${Math.abs(pct)}%`);
}

/** Big money figure: currency and cents set smaller so the amount leads. */
export function fig(cents, { cls = '', showCurrency = true } = {}) {
  const neg = cents < 0;
  const [whole, dec] = nf.format(Math.abs(cents || 0) / 100).split('.');
  return h('span', { class: `fig ${cls}`.trim(), 'aria-label': money(cents) },
    showCurrency && store.settings.currency && h('span', { class: 'cur' }, store.settings.currency),
    `${neg ? '−' : ''}${whole}`,
    h('span', { class: 'dec' }, `.${dec}`));
}

/** Stable, pleasant avatar colour from a name. */
export function avatarColor(name) {
  const hues = ['#1e7a4f', '#2563a8', '#9c36b5', '#c2255c', '#b35c00', '#0c8599', '#5f3dc4', '#795548'];
  let hsh = 0;
  for (const ch of String(name)) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  return hues[hsh % hues.length];
}

/** Grey shimmering blocks shown while a screen loads. */
export function skeleton(blocks = [[1, 140]], { cols = 'repeat(auto-fill, minmax(200px, 1fr))' } = {}) {
  return h('div', { class: 'sk-grid', style: { gridTemplateColumns: cols }, 'aria-busy': 'true', 'aria-label': 'Loading' },
    blocks.flatMap(([n, height]) => Array.from({ length: n }, () => h('div', { class: 'skeleton', style: { height: `${height}px` } }))));
}

/** 1,284 · 12.9K · 4.2M (no currency) */
export function compact(cents) {
  const v = (cents || 0) / 100;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(v);
}

/** Starts a file download from a same-origin URL (cookies are sent). */
export function download(url) {
  const a = h('a', { href: url, download: '' });
  document.body.append(a);
  a.click();
  a.remove();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openModals.length) {
    const top = openModals[openModals.length - 1];
    if (top.dismissable) top.close();
  }
});

export const closeAllModals = () => [...openModals].forEach((m) => m.close());

export function confirmDialog(message, { title = 'Are you sure?', okLabel = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    const m = modal({
      title,
      size: 'narrow',
      body: [h('p', { style: { margin: 0 } }, message)],
      footer: [
        h('button', { onclick: () => m.close(false) }, 'Cancel'),
        h('button', { class: danger ? 'danger solid' : 'primary', onclick: () => m.close(true) }, okLabel),
      ],
      onClose: (r) => resolve(!!r),
    });
  });
}

// ---- Forms ------------------------------------------------------------------

export function fieldEl(f) {
  const id = `f_${f.name}_${Math.random().toString(36).slice(2, 7)}`;
  let input;
  switch (f.type) {
    case 'select':
      input = h('select', { id, name: f.name },
        f.options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)),
      );
      break;
    case 'checkbox':
      input = h('input', { type: 'checkbox', id, name: f.name, checked: !!f.value });
      return h('label', { class: 'check' }, input, f.label);
    case 'textarea':
      input = h('textarea', { id, name: f.name, rows: 3, value: f.value ?? '', placeholder: f.placeholder });
      break;
    case 'money':
      input = h('input', { type: 'text', inputmode: 'decimal', id, name: f.name, value: f.value == null ? '' : centsToInput(f.value), placeholder: f.placeholder ?? '0.00', autocomplete: 'off' });
      break;
    case 'pin':
      input = h('input', { type: 'password', inputmode: 'numeric', pattern: '[0-9]*', id, name: f.name, value: f.value ?? '', autocomplete: 'new-password', placeholder: f.placeholder });
      break;
    case 'number':
      input = h('input', { type: 'text', inputmode: 'decimal', id, name: f.name, value: f.value ?? '', placeholder: f.placeholder, autocomplete: 'off' });
      break;
    default: {
      const listId = f.suggestions ? `${id}_list` : null;
      input = h('input', { type: f.type || 'text', id, name: f.name, value: f.value ?? '', placeholder: f.placeholder, autocomplete: 'off', maxlength: f.max, list: listId });
      if (listId) input = h('span', { style: { display: 'contents' } }, input, h('datalist', { id: listId }, f.suggestions.map((s) => h('option', { value: s }))));
    }
  }
  return h('label', { class: 'field', for: id }, h('span', {}, f.label), input, f.help && h('small', { class: 'help' }, f.help));
}

export function readFields(form, fields) {
  const out = {};
  for (const f of fields) {
    const el = form.querySelector(`[name="${f.name}"]`);
    if (!el) continue;
    if (f.type === 'checkbox') out[f.name] = el.checked;
    else if (f.type === 'money') {
      const raw = el.value.trim();
      if (!raw) {
        if (f.required) throw new Error(`${f.label} is required`);
        out[f.name] = f.emptyValue ?? null;
      } else {
        const c = parseMoney(raw);
        if (Number.isNaN(c)) throw new Error(`${f.label}: enter an amount like 250 or 99.50`);
        out[f.name] = c;
      }
    } else if (f.type === 'number') {
      const raw = el.value.trim();
      if (!raw) {
        if (f.required) throw new Error(`${f.label} is required`);
        out[f.name] = null;
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`${f.label} must be a number`);
        out[f.name] = n;
      }
    } else {
      const v = el.value.trim();
      if (f.required && !v) throw new Error(`${f.label} is required`);
      out[f.name] = v;
    }
  }
  return out;
}

/**
 * formModal({ title, fields, submitLabel, onSubmit(values) → Promise, extra, danger })
 * Keeps the modal open and shows the error if onSubmit throws.
 */
export function formModal({ title, fields, submitLabel = 'Save', onSubmit, extraBody = [], extraFooter = [], size = '' }) {
  return new Promise((resolve) => {
    const err = h('div', { class: 'form-error hidden' });
    const form = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); submit(); } },
      err,
      fields.map((f) => (Array.isArray(f) ? h('div', { class: 'grid-2' }, f.map(fieldEl)) : fieldEl(f))),
      extraBody,
      h('button', { type: 'submit', class: 'hidden' }),
    );
    const saveBtn = h('button', { class: 'primary', onclick: () => submit() }, submitLabel);
    const m = modal({
      title,
      size,
      body: [form],
      footer: [...extraFooter, h('button', { onclick: () => m.close() }, 'Cancel'), saveBtn],
      onClose: (r) => resolve(r ?? null),
    });
    const flat = fields.flat();
    async function submit() {
      err.classList.add('hidden');
      try {
        const values = readFields(form, flat);
        saveBtn.disabled = true;
        const result = await onSubmit(values, m);
        m.close(result ?? values);
      } catch (e) {
        saveBtn.disabled = false;
        if (e?.cancelled) return;
        err.textContent = e.message;
        err.classList.remove('hidden');
      }
    }
  });
}

// ---- PIN pad ----------------------------------------------------------------

/** Renders a PIN pad. onSubmit(pin) may throw to show an error and reset. */
export function pinPad({ onSubmit, maxLen = 8, submitLabel = 'Enter' }) {
  let pin = '';
  const dots = h('div', { class: 'pin-dots' });
  const error = h('div', { class: 'pin-error' });
  let busy = false;
  const render = () => mount(dots, Array.from({ length: Math.max(4, pin.length) }, (_, i) => h('i', { class: i < pin.length ? 'on' : '' })));
  const press = (k) => {
    if (busy) return;
    error.textContent = '';
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k === 'ok') return go();
    else if (pin.length < maxLen) pin += k;
    render();
  };
  async function go() {
    if (pin.length < 4) {
      error.textContent = 'Enter at least 4 digits';
      return;
    }
    busy = true;
    try {
      await onSubmit(pin);
    } catch (e) {
      error.textContent = e.message;
      pin = '';
      render();
      dots.classList.remove('shake');
      void dots.offsetWidth;
      dots.classList.add('shake');
    } finally {
      busy = false;
    }
  }
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0', 'ok'];
  const el = h('div', { class: 'pinpad' },
    dots,
    h('div', { class: 'pin-keys' },
      keys.map((k) =>
        h('button', { type: 'button', class: k === 'ok' ? 'primary' : '', onclick: () => press(k) },
          k === 'back' ? '⌫' : k === 'ok' ? submitLabel : k),
      ),
    ),
    error,
  );
  const onKey = (e) => {
    if (!el.isConnected) return document.removeEventListener('keydown', onKey);
    if (openModals.length && !openModals[openModals.length - 1].el.contains(el)) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
    else if (e.key === 'Enter') { e.preventDefault(); press('ok'); }
  };
  document.addEventListener('keydown', onKey);
  render();
  return el;
}

/** Asks for a manager PIN. Resolves the PIN, or null if cancelled. */
export function askPin(message) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title: 'Manager approval',
      size: 'narrow',
      body: [
        h('p', { class: 'muted', style: { margin: 0, textAlign: 'center' } }, message),
        pinPad({
          submitLabel: 'OK',
          onSubmit: (pin) => {
            done = true;
            m.close();
            resolve(pin);
          },
        }),
      ],
      onClose: () => !done && resolve(null),
    });
  });
}
