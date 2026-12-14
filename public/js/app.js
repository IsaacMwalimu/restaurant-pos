import { api, setUnauthorizedHandler } from './api.js';
import { store, can } from './store.js';
import { h, mount, pinPad, modal, formModal, toast, showError, closeAllModals, icon, getTheme, setTheme, avatarColor } from './ui.js';
import posView from './views/pos.js';
import kitchenView from './views/kitchen.js';
import ordersView from './views/orders.js';
import customersView from './views/customers.js';
import dashboardView from './views/dashboard.js';
import shiftsView from './views/shifts.js';
import menuView from './views/menu.js';
import inventoryView from './views/inventory.js';
import purchasesView from './views/purchases.js';
import expensesView from './views/expenses.js';
import reportsView from './views/reports.js';
import usersView from './views/users.js';
import settingsView from './views/settings.js';
import auditView from './views/audit.js';

const ROUTES = [
  { path: 'pos', label: 'Tables', icon: 'grid', role: 'cashier', view: posView },
  { path: 'kitchen', label: 'Kitchen', icon: 'flame', role: 'cashier', view: kitchenView },
  { path: 'orders', label: 'Orders', icon: 'receipt', role: 'cashier', view: ordersView },
  { path: 'shifts', label: 'Cash', icon: 'cash', role: 'cashier', view: shiftsView },
  { path: 'customers', label: 'Customers', icon: 'users', role: 'cashier', view: customersView },
  { sep: true, role: 'manager' },
  { path: 'dashboard', label: 'Dashboard', icon: 'activity', role: 'manager', view: dashboardView },
  { path: 'menu', label: 'Menu', icon: 'book', role: 'manager', view: menuView },
  { path: 'inventory', label: 'Stock', icon: 'package', role: 'manager', view: inventoryView },
  { path: 'purchases', label: 'Purchases', icon: 'truck', role: 'manager', view: purchasesView },
  { path: 'expenses', label: 'Expenses', icon: 'wallet', role: 'manager', view: expensesView },
  { path: 'reports', label: 'Reports', icon: 'chart', role: 'manager', view: reportsView },
  { path: 'audit', label: 'Audit', icon: 'shield', role: 'manager', view: auditView },
  { path: 'users', label: 'Staff', icon: 'userCog', role: 'admin', view: usersView },
  { path: 'settings', label: 'Settings', icon: 'settings', role: 'manager', view: settingsView },
];

const app = document.getElementById('app');
let cleanup = null;
let shell = null;
let loginTimer = null;

const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');

function teardown() {
  try {
    cleanup?.();
  } catch {}
  cleanup = null;
  shell = null;
  clearInterval(loginTimer);
  window.onhashchange = null;
}

// ---- Login ------------------------------------------------------------------

async function showLogin() {
  teardown();
  closeAllModals();
  let data;
  try {
    data = await api('GET', '/api/auth/users');
  } catch (e) {
    return showFatal(e);
  }
  document.title = `${data.business_name} · POS`;
  const panel = h('div', { class: 'login-inner' });
  const clock = h('div', { class: 'clock-big' });
  const date = h('div', { class: 'date' });
  const tick = () => {
    const d = new Date();
    clock.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    date.textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  };
  tick();
  loginTimer = setInterval(tick, 10000);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  // Step 1: pick your name.
  const chooseUser = () =>
    mount(panel,
      h('div', { class: 'hello' }, greeting),
      h('h2', {}, 'Who’s on the till?'),
      data.demo && h('p', { class: 'muted small', style: { marginTop: '-4px' } }, 'Online demo: tap Admin and use PIN 1234. Data resets from time to time.'),
      h('div', { class: 'user-tiles big' }, data.users.map((u) =>
        h('button', { class: 'user-tile', onclick: () => enterPin(u) },
          h('span', { class: 'avatar', style: { '--av': avatarColor(u.name) } }, initials(u.name)),
          h('span', {}, u.name, h('small', {}, u.role)),
        ))),
    );

  // Step 2: your PIN.
  const enterPin = (u) =>
    mount(panel,
      h('div', { class: 'pin-step' },
        h('button', { class: 'ghost sm', style: { alignSelf: 'flex-start', marginLeft: '-8px' }, onclick: chooseUser }, icon('chevronLeft', 16), 'Not you?'),
        h('div', { class: 'who' },
          h('span', { class: 'avatar', style: { '--av': avatarColor(u.name) } }, initials(u.name)),
          h('div', {}, h('h3', {}, `Hi, ${u.name.split(' ')[0]}`), h('div', { class: 'muted small' }, `${u.role[0].toUpperCase()}${u.role.slice(1)} · enter your PIN`))),
        data.demo && h('p', { class: 'muted small' }, 'Online demo PIN: 1234'),
        pinPad({
          onSubmit: async (pin) => {
            await api('POST', '/api/auth/login', { user_id: u.id, pin });
            await loadSessionAndShow();
          },
        }),
      ),
    );

  mount(app,
    h('div', { class: 'login' },
      h('div', { class: 'login-brand' },
        h('div', { class: 'dots' }),
        h('div', {}, h('div', { class: 'rail-mark-lg' }, (data.business_name || 'P').trim()[0].toUpperCase()), h('h1', {}, data.business_name),
          h('p', { class: 'tag' }, 'Tables, kitchen, payments and the books — all on one counter.')),
        h('div', {}, clock, date),
      ),
      h('div', { class: 'login-panel' }, panel),
    ),
  );
  if (data.users.length === 1) enterPin(data.users[0]);
  else chooseUser();
}

function showFatal(err) {
  mount(app,
    h('div', { class: 'login', style: { gridTemplateColumns: '1fr' } },
      h('div', { class: 'login-panel', style: { alignItems: 'center' } },
        h('div', { class: 'card card-pad stack', style: { maxWidth: '440px' } },
          h('h3', {}, 'The POS server can’t be reached'),
          h('p', { class: 'muted' }, `${err.message} Check that the Restaurant POS window is still open on the main computer.`),
          h('button', { class: 'primary', onclick: () => start() }, icon('refresh', 18), 'Try again'),
        ),
      ),
    ),
  );
}

// ---- Shell ------------------------------------------------------------------

async function loadSessionAndShow() {
  const me = await api('GET', '/api/auth/me');
  store.user = me.user;
  store.settings = me.settings;
  showShell();
}

// Wide sidebar (icons + labels) or slim rail; remembered on this device.
const getSlim = () => {
  try {
    return localStorage.getItem('pos-rail') === 'slim';
  } catch {
    return false;
  }
};
function setSlim(slim) {
  try {
    localStorage.setItem('pos-rail', slim ? 'slim' : 'wide');
  } catch {}
  document.querySelector('.shell')?.classList.toggle('slim', slim);
}

function showShell() {
  teardown();
  const nav = h('div', { style: { display: 'contents' } });
  const main = h('main', { id: 'view' });
  const name = store.settings.business_name || 'POS';
  mount(app,
    h('div', { class: `shell${getSlim() ? ' slim' : ''}` },
      h('nav', { class: 'rail', 'aria-label': 'Main' },
        h('div', { class: 'brand' },
          h('button', { class: 'mark', title: 'Show the wide menu', 'aria-label': 'Show the wide menu', onclick: () => setSlim(false) }, initials(name)[0]),
          h('span', { class: 'brand-name' }, name),
          h('button', { class: 'collapse', title: 'Collapse the menu', 'aria-label': 'Collapse the menu', onclick: () => setSlim(true) }, icon('chevronLeft', 18)),
        ),
        nav,
        h('div', { class: 'bottom' },
          h('button', { class: 'account', onclick: accountMenu, title: `${store.user.name} (${store.user.role}) — theme, PIN, log out` },
            h('span', { class: 'me', style: { background: avatarColor(store.user.name) } }, initials(store.user.name)),
            h('span', { class: 'lbl short' }, store.user.name.split(' ')[0]),
            h('span', { class: 'who' }, h('b', {}, store.user.name), h('small', {}, store.user.role))),
        ),
      ),
      main,
    ),
  );
  shell = { nav, main };
  document.title = `${store.settings.business_name} · POS`;
  window.onhashchange = route;
  route();
}

const darkNow = () => {
  const t = getTheme();
  return t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
};

function route() {
  if (!shell) return;
  const [path, arg] = location.hash.replace(/^#\/?/, '').split('/');
  const r = ROUTES.find((x) => x.path === path && can(x.role));
  if (!r) {
    if (location.hash !== '#/pos') location.hash = '#/pos';
    else render(ROUTES[0]);
    return;
  }
  render(r, arg);
}

function render(r, arg) {
  mount(shell.nav, ROUTES.filter((x) => can(x.role)).map((x) =>
    x.sep
      ? h('div', { class: 'sep' })
      : h('a', { href: `#/${x.path}`, class: x === r ? 'active' : '', 'aria-current': x === r ? 'page' : null, title: x.label }, icon(x.icon, 20), h('span', { class: 'lbl' }, x.label)),
  ));
  try {
    cleanup?.();
  } catch {}
  cleanup = null;
  closeAllModals();
  shell.main.replaceChildren();
  shell.main.scrollTop = 0;
  shell.main.classList.add('entering');
  clearTimeout(shell.enterTimer);
  shell.enterTimer = setTimeout(() => shell.main?.classList.remove('entering'), 400);
  try {
    cleanup = r.view(shell.main, arg) || null;
  } catch (e) {
    showError(e);
  }
}

window.addEventListener('settings-changed', () => {
  document.title = `${store.settings.business_name} · POS`;
});

function accountMenu() {
  const act = (iconName, label, sub, fn, cls = '') =>
    h('button', { class: cls, onclick: () => { m.close(); fn(); } }, icon(iconName, 20), h('span', { class: 'txt' }, label, sub && h('small', {}, sub)));
  const m = modal({
    title: store.user.name,
    size: 'narrow',
    body: [
      h('p', { class: 'muted', style: { textTransform: 'capitalize', marginTop: '-6px' } }, `${store.user.role} account`),
      h('div', { class: 'action-list' },
        act(darkNow() ? 'sun' : 'moon', darkNow() ? 'Switch to light theme' : 'Switch to dark theme', 'Remembered on this device', () => setTheme(darkNow() ? 'light' : 'dark')),
        act('layers', getSlim() ? 'Wide side menu' : 'Slim side menu', getSlim() ? 'Bigger icons with labels' : 'More room for the screen', () => setSlim(!getSlim())),
        act('keyboard', 'Keyboard shortcuts', 'Faster order taking on a keyboard', showShortcuts),
        act('lock', 'Change my PIN', null, changePin),
        act('logout', 'Log out', 'Hand the till to someone else', logout, 'danger'),
      ),
    ],
  });
}

async function logout() {
  try {
    await api('POST', '/api/auth/logout');
  } catch {}
  store.user = null;
  history.replaceState(null, '', '#/pos');
  showLogin();
}

function changePin() {
  formModal({
    title: 'Change my PIN',
    size: 'narrow',
    fields: [
      { name: 'current_pin', label: 'Current PIN', type: 'pin', required: true },
      { name: 'new_pin', label: 'New PIN (4–8 digits)', type: 'pin', required: true },
      { name: 'confirm', label: 'Repeat new PIN', type: 'pin', required: true },
    ],
    submitLabel: 'Change PIN',
    onSubmit: async (v) => {
      if (v.new_pin !== v.confirm) throw new Error('The new PINs do not match');
      await api('POST', '/api/auth/change-pin', { current_pin: v.current_pin, new_pin: v.new_pin });
      toast('PIN changed', 'ok');
    },
  });
}

export function showShortcuts() {
  const row = (keys, what) => h('tr', {}, h('td', {}, keys.map((k) => [h('span', { class: 'kbd' }, k), ' '])), h('td', {}, what));
  modal({
    title: 'Keyboard shortcuts',
    body: [
      h('p', { class: 'muted' }, 'On the order screen, when you are not typing in a box:'),
      h('table', { class: 'data' }, h('tbody', {},
        row(['0–9'], 'Set the quantity for the next item you tap (e.g. 3 then Burger adds 3)'),
        row(['/'], 'Search the menu (Enter adds the first match)'),
        row(['F2'], 'Send new items to the kitchen'),
        row(['F3'], 'Print the bill'),
        row(['F4'], 'Take payment'),
        row(['F6'], 'Split or move items'),
        row(['Esc'], 'Clear the quantity, close a dialog, or go back to the tables'),
        row(['?'], 'Show this list'),
      )),
      h('p', { class: 'muted small' }, 'In the payment dialog, press Enter to take the payment.'),
    ],
  });
}

// ---- Start ------------------------------------------------------------------

setUnauthorizedHandler(() => {
  if (store.user) {
    store.user = null;
    toast('Your session ended — please log in again', 'error');
    showLogin();
  }
});

async function start() {
  try {
    await loadSessionAndShow();
  } catch (e) {
    if (e.status === 401) showLogin();
    else showFatal(e);
  }
}

start();
