import { q } from './db.js';

// All values are stored as strings. Booleans are '1' / '0'.
export const DEFAULT_SETTINGS = {
  business_name: 'My Restaurant',
  address: '',
  phone: '',
  tax_id: '',
  currency: 'KES',
  tax_label: 'VAT',
  tax_rate: '16',
  tax_inclusive: '1',
  receipt_footer: 'Thank you for dining with us!',
  mobile_money_label: 'M-Pesa',
  print_kitchen_tickets: '0',
  auto_print_receipt: '0',
  require_shift_for_cash: '1',
  cash_denominations: '1000,500,200,100,50,20,10,5,1',
  auto_backup: '1',
  backup_keep_days: '14',
  service_charge_rate: '0',
  service_charge_label: 'Service charge',
  service_charge_dine_in_only: '1',
  service_charge_min_guests: '0',
  tips_enabled: '1',
};

let cache = null;

export function getSettings() {
  if (!cache) {
    cache = { ...DEFAULT_SETTINGS };
    for (const row of q.all('SELECT key, value FROM settings')) {
      if (row.key in DEFAULT_SETTINGS) cache[row.key] = row.value;
    }
  }
  return cache;
}

export function saveSettings(patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    q.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      String(value),
    );
  }
  cache = null;
  return getSettings();
}
