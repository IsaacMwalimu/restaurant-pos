// Payment dialog: cash (with change), mobile money, card, customer account.
// Split payments and "split equally" — the dialog stays open until the balance is zero.
import { api, withApproval } from '../api.js';
import { h, mount, money, amount, modal, toast, methodLabel, orderTitle, parseMoney, centsToInput, timeFmt, icon, fig } from '../ui.js';
import { store } from '../store.js';
import { pickCustomer } from './customers.js';
import { openShiftDialog } from './shifts.js';

const METHOD_ICON = { cash: 'cash', mobile: 'phone', card: 'card', account: 'book' };

function quickCash(balance) {
  const units = balance / 100;
  const out = new Set([balance]);
  for (const step of [50, 100, 200, 500, 1000]) {
    const v = Math.ceil(units / step) * step * 100;
    if (v > balance) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 4);
}

export function openPayModal(order, { onUpdate, onPaid, onShiftOpened }) {
  let o = order;
  let method = 'cash';
  let customer = o.customer_id ? { id: o.customer_id, name: o.customer_name } : null;
  let customerInfo = null;
  let busy = false;
  let ways = 0; // "split equally" between this many people (0 = off)
  let paidWays = 0;
  let tip = 0; // cents, on top of the bill
  let tipMode = 'none'; // none | 5 | 10 | 15 | custom | change
  const tipsOn = () => store.settings.tips_enabled === '1' && method !== 'account';

  const body = h('div', { class: 'stack' });
  const err = h('div', { class: 'form-error hidden' });
  const takeBtn = h('button', { class: 'ok big', onclick: submit });
  const m = modal({
    title: `Payment · ${orderTitle(o)}`,
    body: [err, body],
    footer: [h('button', { class: 'big', onclick: () => m.close() }, 'Close'), takeBtn],
    autofocus: false,
  });

  let amountInput;
  let refInput;
  let changeEl;
  let tipEl;
  let tipInput;

  const showErr = (msg) => {
    err.textContent = msg;
    err.classList.toggle('hidden', !msg);
  };

  const suggested = () => {
    if (!ways) return o.balance_cents;
    const left = Math.max(1, ways - paidWays);
    return Math.ceil(o.balance_cents / left);
  };

  /** Bill amount this payment covers (cash: capped at the share; others: as typed). */
  const billPart = () => {
    const c = parseMoney(amountInput.value);
    if (Number.isNaN(c)) return 0;
    return method === 'cash' ? Math.min(c, Math.min(suggested(), o.balance_cents)) : c;
  };

  function computeTip() {
    if (!tipsOn()) return 0;
    if (tipMode === 'none') return 0;
    if (tipMode === 'custom') {
      const t = parseMoney(tipInput?.value || '');
      return Number.isNaN(t) ? 0 : t;
    }
    if (tipMode === 'change') {
      const c = parseMoney(amountInput.value);
      return Number.isNaN(c) ? 0 : Math.max(0, c - billPart());
    }
    return Math.round((billPart() * Number(tipMode)) / 100);
  }

  function updateChange() {
    tip = computeTip();
    renderTipState();
    const part = billPart();
    mount(takeBtn, icon('check', 20), part ? `Take ${money(part + (method === 'cash' ? 0 : tip))}` : 'Take payment');
    if (!changeEl) return;
    const c = parseMoney(amountInput.value);
    const target = Math.min(suggested(), o.balance_cents) + tip;
    const diff = Number.isNaN(c) ? -target : c - target;
    changeEl.className = `change-box${diff < 0 ? ' short' : ''}`;
    const canTip = tipsOn();
    if (tipMode === 'change' && tip > 0) {
      mount(changeEl,
        h('span', {}, 'No change to give', h('div', { class: 'small', style: { fontWeight: 600 } }, `${money(tip)} kept as a tip`)),
        h('button', { class: 'sm', onclick: () => { tipMode = 'none'; updateChange(); } }, 'Give change instead'));
      return;
    }
    mount(changeEl,
      h('span', {}, diff > 0 ? 'Change' : diff < 0 ? (tip && c >= target - tip ? 'Not enough for the tip' : ways ? 'Short of this share' : 'Still due after this') : tip ? 'Exact, with tip' : 'Exact'),
      h('span', { class: 'row nowrap', style: { gap: '12px' } },
        diff > 0 && canTip && h('button', { class: 'sm', onclick: () => { tipMode = 'change'; updateChange(); } }, icon('heart', 14), 'Keep as tip'),
        h('span', { class: 'v' }, money(Math.abs(diff)))));
  }

  function renderTipState() {
    if (!tipEl) return;
    for (const b of tipEl.querySelectorAll('[data-tip]')) b.classList.toggle('on', b.dataset.tip === (tipMode === 'change' ? 'none' : tipMode) && !(tipMode === 'change' && tip > 0));
    const sum = tipEl.querySelector('.tip-sum');
    if (sum) {
      sum.textContent = tip
        ? method === 'cash'
          ? `${money(tip)} tip stays in the drawer for the staff — the shift report shows who earned it`
          : `Charge ${money(billPart() + tip)} in total — ${money(billPart())} bill + ${money(tip)} tip`
        : '';
    }
  }

  function tipRow() {
    if (!tipsOn()) {
      tipEl = null;
      return null;
    }
    tipInput = h('input', {
      class: `tip-custom${tipMode === 'custom' ? '' : ' hidden'}`, inputmode: 'decimal', placeholder: 'Tip amount',
      oninput: updateChange, onkeydown: (e) => e.key === 'Enter' && submit(),
    });
    const choose = (mode) => {
      tipMode = tipMode === mode && mode !== 'none' ? 'none' : mode;
      tipInput.classList.toggle('hidden', tipMode !== 'custom');
      if (tipMode === 'custom') setTimeout(() => tipInput.focus(), 10);
      updateChange();
    };
    const opts = [['none', 'No tip'], ['5', '5%'], ['10', '10%'], ['15', '15%'], ['custom', 'Other']];
    tipEl = h('div', { class: 'tip-row' },
      h('div', { class: 'row nowrap', style: { gap: '8px' } },
        h('span', { class: 'tip-lbl' }, icon('heart', 16), 'Tip'),
        h('div', { class: 'seg tip-seg' }, opts.map(([k, l]) => h('button', { 'data-tip': k, onclick: () => choose(k) }, l))),
      ),
      tipInput,
      h('div', { class: 'tip-sum small muted strong' }),
    );
    return tipEl;
  }

  async function loadCustomerInfo() {
    customerInfo = null;
    if (!customer) return;
    try {
      customerInfo = await api('GET', `/api/customers/${customer.id}`);
    } catch {}
    if (method === 'account') render();
  }

  function render() {
    const bal = o.balance_cents;
    const sug = Math.min(suggested(), bal);
    amountInput = h('input', {
      class: 'amount-input',
      inputmode: 'decimal',
      value: centsToInput(sug),
      autocomplete: 'off',
      oninput: updateChange,
      onfocus: (e) => e.target.select(),
      onkeydown: (e) => e.key === 'Enter' && submit(),
    });
    refInput = null;
    changeEl = null;

    let fields;
    if (method === 'cash') {
      changeEl = h('div', { class: 'change-box' });
      fields = [
        h('label', { class: 'field' }, h('span', {}, 'Cash received'), amountInput),
        h('div', { class: 'quick' }, quickCash(sug).map((c) =>
          h('button', { onclick: () => { amountInput.value = centsToInput(c); updateChange(); } }, c === sug ? 'Exact' : amount(c)),
        )),
        changeEl,
      ];
    } else if (method === 'mobile' || method === 'card') {
      refInput = h('input', {
        placeholder: method === 'mobile' ? 'e.g. QK7A1B2C3D' : 'Optional',
        autocomplete: 'off',
        style: { textTransform: method === 'mobile' ? 'uppercase' : null },
        onkeydown: (e) => e.key === 'Enter' && submit(),
      });
      fields = [
        h('div', { class: 'grid-2' },
          h('label', { class: 'field' }, h('span', {}, 'Amount'), amountInput),
          h('label', { class: 'field' }, h('span', {}, method === 'mobile' ? 'Transaction code' : 'Approval code'), refInput),
        ),
      ];
    } else {
      const ci = customerInfo;
      fields = [
        h('div', { class: 'field' },
          h('span', {}, 'Charge to'),
          h('div', { class: 'row' },
            icon('user', 18),
            h('strong', {}, customer ? customer.name : 'No customer chosen'),
            h('span', { class: 'spacer' }),
            h('button', { class: 'sm', onclick: async () => {
              const c = await pickCustomer({ creditOnly: true });
              if (c) {
                customer = c;
                loadCustomerInfo();
                render();
              }
            } }, customer ? 'Change' : 'Choose customer'),
          ),
          ci && h('small', { class: 'help' },
            ci.credit_limit_cents > 0
              ? `Owes ${money(ci.balance_cents)} of a ${money(ci.credit_limit_cents)} limit · ${money(Math.max(0, ci.credit_limit_cents - ci.balance_cents))} available`
              : 'Not set up for credit. A manager can give this customer a credit limit under Customers.'),
        ),
        h('label', { class: 'field' }, h('span', {}, 'Amount'), amountInput),
      ];
    }

    mount(body,
      h('div', { class: 'due' },
        h('div', {},
          h('div', { class: 'label' }, o.paid_cents ? 'Balance due' : 'Total due'),
          h('div', { class: 'amount' }, fig(bal))),
        o.paid_cents > 0 && h('div', { class: 'muted strong small right' }, `${money(o.paid_cents)} paid of ${money(o.total_cents)}`),
      ),
      h('div', { class: 'split-bar' },
        icon('users', 18),
        h('span', { class: 'txt' }, ways ? `Split ${ways} ways — person ${Math.min(paidWays + 1, ways)} pays ${money(sug)}` : 'Split the bill equally between'),
        h('span', { class: 'ways' },
          [2, 3, 4, 5, 6].map((n) => h('button', { class: `sm ${ways === n ? 'on' : 'quiet'}`, title: `${n} people`, onclick: () => { ways = ways === n ? 0 : n; paidWays = 0; render(); } }, `${n}`))),
      ),
      o.payments.length > 0 && h('div', { class: 'pay-list' },
        o.payments.map((p) =>
          h('div', { class: 'p' },
            icon(METHOD_ICON[p.method], 16),
            h('span', { class: 'strong' }, methodLabel(p.method)),
            p.reference && h('span', { class: 'muted small' }, p.reference),
            p.customer_name && h('span', { class: 'muted small' }, p.customer_name),
            h('span', { class: 'muted small' }, timeFmt(p.created_at)),
            h('span', { class: 'spacer' }),
            h('strong', { class: 'num' }, amount(p.amount_cents)),
            h('button', { class: 'sm ghost icon-only', title: 'Remove payment (manager)', onclick: () => removePayment(p) }, icon('x', 16)),
          ),
        ),
      ),
      h('div', { class: 'methods' },
        ['cash', 'mobile', 'card', 'account'].map((k) =>
          h('button', { class: method === k ? 'on' : '', onclick: () => {
            method = k;
            if (tipMode === 'change' && k !== 'cash') tipMode = 'none';
            showErr('');
            render();
          } }, icon(METHOD_ICON[k], 24), methodLabel(k)),
        ),
      ),
      fields,
      tipRow(),
    );
    updateChange();
    setTimeout(() => (method === 'mobile' ? refInput : amountInput)?.focus(), 20);
  }

  async function submit() {
    if (busy) return;
    showErr('');
    const cents = parseMoney(amountInput.value);
    if (Number.isNaN(cents) || cents <= 0) return showErr('Enter an amount');
    const payload = { method };
    tip = computeTip();
    if (tip) payload.tip_cents = tip;
    if (method === 'cash') {
      if (cents < Math.min(suggested(), o.balance_cents) + tip && tip) return showErr('The cash received does not cover the bill and the tip');
      payload.tendered_cents = cents;
      payload.amount_cents = Math.min(cents, Math.min(suggested(), o.balance_cents));
    } else {
      if (cents > o.balance_cents) return showErr(`That is more than the balance (${money(o.balance_cents)})`);
      payload.amount_cents = cents;
      payload.reference = refInput?.value.trim().toUpperCase() || null;
      if (method === 'mobile' && !payload.reference) return showErr('Enter the transaction code from the customer’s confirmation message');
    }
    if (method === 'account') {
      if (!customer) return showErr('Choose the customer to charge');
      payload.customer_id = customer.id;
    }
    busy = true;
    takeBtn.disabled = true;
    try {
      let r;
      try {
        r = await api('POST', `/api/orders/${o.id}/payments`, payload);
      } catch (e) {
        if (e.code !== 'NO_SHIFT') throw e;
        const s = await openShiftDialog('Cash payments are counted against a shift, so one needs to be open first.');
        if (!s) return;
        onShiftOpened?.(s);
        r = await api('POST', `/api/orders/${o.id}/payments`, payload);
      }
      o = r;
      onUpdate(r);
      if (r.status === 'paid') {
        m.close();
        onPaid(r, r.last_change_cents || 0);
        return;
      }
      if (ways) paidWays += 1;
      tipMode = 'none';
      const last = r.payments[r.payments.length - 1];
      toast(`${methodLabel(method)} ${money(last.amount_cents)} received${r.last_change_cents ? `, change ${money(r.last_change_cents)}` : ''} · ${money(r.balance_cents)} left`, 'ok');
      method = 'cash';
      render();
    } catch (e) {
      showErr(e.message);
    } finally {
      busy = false;
      takeBtn.disabled = false;
    }
  }

  async function removePayment(p) {
    try {
      const r = await withApproval('POST', `/api/orders/${o.id}/payments/${p.id}/remove`, {});
      o = r;
      onUpdate(r);
      if (ways && paidWays > 0) paidWays -= 1;
      render();
      toast('Payment removed');
    } catch (e) {
      if (!e.cancelled) showErr(e.message);
    }
  }

  render();
  if (customer) loadCustomerInfo();
}
