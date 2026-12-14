import { Router } from 'express';
import { q } from '../db.js';
import { HttpError, reqInt, badRequest } from '../http.js';
import {
  checkThrottle, recordFailure, clearFailures, verifyPin, validatePin, hashPin,
  createSession, destroySession, requireAuth,
} from '../auth.js';
import { getSettings } from '../settings.js';
import { audit, auditOnError } from '../audit.js';
import { DEMO } from '../demo.js';

const r = Router();

// Public: who can log in on this terminal.
r.get('/users', (_req, res) => {
  res.json({
    business_name: getSettings().business_name,
    demo: DEMO,
    users: q.all('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name'),
  });
});

r.post('/login', (req, res) => {
  const userId = reqInt(req.body.user_id, 'User', { min: 1 });
  const key = `login:${userId}`;
  checkThrottle(key);
  const user = q.get('SELECT * FROM users WHERE id = ? AND active = 1', userId);
  if (!user || !verifyPin(req.body.pin ?? '', user.pin_hash)) {
    recordFailure(key);
    throw auditOnError(new HttpError(401, 'Wrong PIN'), 'auth.login_failed', `Wrong PIN for ${user?.name || `user #${userId}`}`, { user_id: user?.id ?? null });
  }
  clearFailures(key);
  createSession(res, user.id);
  audit(req, 'auth.login', `${user.name} logged in`, { user_id: user.id });
  res.json({ user: { id: user.id, name: user.name, role: user.role } });
});

r.post('/logout', (req, res) => {
  if (req.user) audit(req, 'auth.logout', `${req.user.name} logged out`);
  destroySession(req, res);
  res.json({ ok: true });
});

r.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user, settings: getSettings() });
});

r.post('/change-pin', requireAuth, (req, res) => {
  const user = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
  const key = `login:${user.id}`;
  checkThrottle(key);
  if (!verifyPin(req.body.current_pin ?? '', user.pin_hash)) {
    recordFailure(key);
    throw badRequest('Current PIN is wrong');
  }
  const pin = validatePin(req.body.new_pin);
  q.run('UPDATE users SET pin_hash = ? WHERE id = ?', hashPin(pin), user.id);
  audit(req, 'auth.pin_changed', `${user.name} changed their PIN`);
  res.json({ ok: true });
});

export default r;
