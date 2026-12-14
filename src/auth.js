import crypto from 'node:crypto';
import { q } from './db.js';
import { HttpError, badRequest, forbidden } from './http.js';
import { auditOnError } from './audit.js';

export const ROLES = ['cashier', 'manager', 'admin'];
const RANK = { cashier: 1, manager: 2, admin: 3 };

export const atLeast = (user, role) => !!user && RANK[user.role] >= RANK[role];

// ---- PINs -----------------------------------------------------------------

export function validatePin(pin) {
  const s = String(pin ?? '');
  if (!/^\d{4,8}$/.test(s)) throw badRequest('PIN must be 4–8 digits');
  return s;
}

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPin(pin, stored) {
  try {
    const [salt, hash] = stored.split(':');
    const calc = crypto.scryptSync(String(pin), salt, 32);
    return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
  } catch {
    return false;
  }
}

// ---- Throttling (per user, in memory) --------------------------------------

const failures = new Map();
const MAX_FAILS = 5;
const LOCK_MS = 60_000;

export function checkThrottle(key) {
  const f = failures.get(key);
  if (f && f.until > Date.now()) {
    const secs = Math.ceil((f.until - Date.now()) / 1000);
    throw new HttpError(429, `Too many wrong PINs. Try again in ${secs}s.`);
  }
}

export function recordFailure(key) {
  const f = failures.get(key) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= MAX_FAILS) {
    f.until = Date.now() + LOCK_MS;
    f.count = 0;
  }
  failures.set(key, f);
}

export const clearFailures = (key) => failures.delete(key);

// ---- Sessions --------------------------------------------------------------

const COOKIE = 'pos_sid';
const SESSION_HOURS = 12;
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

function readCookie(req) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

export function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q.run(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES (?, ?, datetime('now','localtime','+${SESSION_HOURS} hours'))`,
    sha256(token),
    userId,
  );
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}`,
  );
}

export function destroySession(req, res) {
  const token = readCookie(req);
  if (token) q.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

export function purgeExpiredSessions() {
  q.run("DELETE FROM sessions WHERE expires_at <= datetime('now','localtime')");
}

export function sessionMiddleware(req, _res, next) {
  const token = readCookie(req);
  if (token) {
    const user = q.get(
      `SELECT u.id, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now','localtime') AND u.active = 1`,
      sha256(token),
    );
    if (user) req.user = user;
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Please log in'));
  next();
}

export const requireRole = (role) => (req, _res, next) => {
  if (!atLeast(req.user, role)) return next(forbidden(`This needs ${role} access`));
  next();
};

/**
 * Returns the user who approves an action: the current user when their role is
 * high enough, otherwise whichever manager/admin's PIN was supplied as
 * `override_pin` in the request body.
 */
export function authorize(req, role, action = 'This action') {
  if (atLeast(req.user, role)) return req.user;
  const pin = req.body?.override_pin;
  if (pin === undefined || pin === null || pin === '') {
    throw forbidden(`${action} needs ${role} approval`, 'OVERRIDE_REQUIRED');
  }
  const key = `override:${req.user.id}`;
  checkThrottle(key);
  const approver = q
    .all('SELECT id, name, role, pin_hash FROM users WHERE active = 1')
    .filter((u) => atLeast(u, role))
    .find((u) => verifyPin(pin, u.pin_hash));
  if (!approver) {
    recordFailure(key);
    throw auditOnError(forbidden(`Incorrect ${role} PIN`, 'OVERRIDE_REQUIRED'), 'override.failed', `Wrong ${role} PIN entered to approve: ${action}`);
  }
  clearFailures(key);
  return { id: approver.id, name: approver.name, role: approver.role };
}
