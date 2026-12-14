// Users (admin) and business settings (admin).
import { Router } from 'express';
import { q, tx } from '../db.js';
import { ROLES, hashPin, validatePin } from '../auth.js';
import { badRequest, notFound, reqStr, bool, idParam } from '../http.js';
import { DEFAULT_SETTINGS, getSettings, saveSettings } from '../settings.js';
import { audit } from '../audit.js';

// ---- Users ------------------------------------------------------------------

export const users = Router();

users.get('/', (_req, res) => {
  res.json(q.all('SELECT id, name, role, active, created_at FROM users ORDER BY active DESC, name'));
});

function roleInput(v) {
  if (!ROLES.includes(v)) throw badRequest('Choose a role');
  return v;
}

users.post('/', (req, res) => {
  const name = reqStr(req.body.name, 'Name', { max: 40 });
  const role = roleInput(req.body.role);
  const pin = validatePin(req.body.pin);
  const r = q.run('INSERT INTO users (name, role, pin_hash) VALUES (?, ?, ?)', name, role, hashPin(pin));
  audit(req, 'user.created', `Added ${name} as ${role}`, { details: { user_id: r.id, role } });
  res.status(201).json({ id: r.id });
});

users.patch('/:id', (req, res) => {
  const id = idParam(req.params.id);
  tx(() => {
    const u = q.get('SELECT * FROM users WHERE id = ?', id);
    if (!u) throw notFound('User not found');
    const name = req.body.name === undefined ? u.name : reqStr(req.body.name, 'Name', { max: 40 });
    const role = req.body.role === undefined ? u.role : roleInput(req.body.role);
    const active = req.body.active === undefined ? u.active : bool(req.body.active) ? 1 : 0;

    if (id === req.user.id && (!active || role !== 'admin')) {
      throw badRequest('You cannot deactivate or demote your own account');
    }
    if (u.role === 'admin' && (role !== 'admin' || !active)) {
      const { n } = q.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?", id);
      if (n === 0) throw badRequest('There must be at least one active admin');
    }

    q.run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', name, role, active, id);
    if (req.body.pin) q.run('UPDATE users SET pin_hash = ? WHERE id = ?', hashPin(validatePin(req.body.pin)), id);
    if (!active || req.body.pin) q.run('DELETE FROM sessions WHERE user_id = ? AND ? != ?', id, id, req.user.id);
    const changes = [
      name !== u.name && `renamed from ${u.name}`,
      role !== u.role && `role ${u.role} → ${role}`,
      active !== u.active && (active ? 'reactivated' : 'deactivated'),
      req.body.pin && 'PIN reset',
    ].filter(Boolean);
    if (changes.length) audit(req, 'user.updated', `${name}: ${changes.join(', ')}`, { details: { user_id: id } });
  });
  res.json({ ok: true });
});

// ---- Settings ---------------------------------------------------------------

export const settings = Router();

settings.get('/', (_req, res) => res.json(getSettings()));

settings.put('/', (req, res) => {
  const patch = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (req.body[key] === undefined) continue;
    patch[key] = String(req.body[key] ?? '').trim();
  }
  if ('business_name' in patch && !patch.business_name) throw badRequest('Business name is required');
  if ('currency' in patch && (!patch.currency || patch.currency.length > 8)) throw badRequest('Currency must be 1–8 characters');
  if ('tax_rate' in patch) {
    const rate = Number(patch.tax_rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw badRequest('Tax rate must be between 0 and 100');
    patch.tax_rate = String(rate);
  }
  for (const key of ['tax_inclusive', 'print_kitchen_tickets', 'auto_print_receipt', 'require_shift_for_cash', 'auto_backup']) {
    if (key in patch) patch[key] = bool(patch[key]) ? '1' : '0';
  }
  if ('cash_denominations' in patch) {
    const list = patch.cash_denominations.split(/[,\s]+/).filter(Boolean).map(Number);
    if (!list.length || list.some((n) => !Number.isFinite(n) || n <= 0)) {
      throw badRequest('Cash denominations must be positive numbers separated by commas, e.g. 1000,500,200');
    }
    patch.cash_denominations = [...new Set(list)].sort((a, b) => b - a).join(',');
  }
  if ('backup_keep_days' in patch) {
    const n = Number(patch.backup_keep_days);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw badRequest('Keep backups for 1–365 days');
    patch.backup_keep_days = String(n);
  }
  for (const key of ['service_charge_dine_in_only', 'tips_enabled']) {
    if (key in patch) patch[key] = bool(patch[key]) ? '1' : '0';
  }
  if ('service_charge_rate' in patch) {
    const rate = Number(patch.service_charge_rate || 0);
    if (!Number.isFinite(rate) || rate < 0 || rate > 50) throw badRequest('Service charge must be between 0 and 50%');
    patch.service_charge_rate = String(rate);
  }
  if ('service_charge_min_guests' in patch) {
    const n = Number(patch.service_charge_min_guests || 0);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw badRequest('Minimum party size must be a whole number from 0 to 100');
    patch.service_charge_min_guests = String(n);
  }
  if ('service_charge_label' in patch && !patch.service_charge_label) patch.service_charge_label = 'Service charge';
  for (const [k, v] of Object.entries(patch)) {
    if (v.length > 300) throw badRequest(`${k} is too long`);
  }
  const before = getSettings();
  const changed = Object.keys(patch).filter((k) => String(before[k]) !== patch[k]);
  const saved = saveSettings(patch);
  if (changed.length) {
    audit(req, 'settings.changed', `Changed ${changed.map((k) => `${k.replace(/_/g, ' ')}: “${before[k]}” → “${saved[k]}”`).join('; ')}`.slice(0, 300), {
      details: Object.fromEntries(changed.map((k) => [k, { from: before[k], to: saved[k] }])),
    });
  }
  res.json(saved);
});
