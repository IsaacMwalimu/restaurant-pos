// Error type + small input validators shared by the API routes.

export class HttpError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (msg, code, details) => new HttpError(400, msg, code, details);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const forbidden = (msg = 'Not allowed', code) => new HttpError(403, msg, code);

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

export function reqStr(v, field, { max = 200, required = true } = {}) {
  if (isBlank(v)) {
    if (required) throw badRequest(`${field} is required`);
    return null;
  }
  const s = String(v).trim();
  if (s.length > max) throw badRequest(`${field} is too long (max ${max} characters)`);
  return s;
}

export const optStr = (v, field, opts = {}) => reqStr(v, field, { ...opts, required: false });

function rangeMsg(field, min, max) {
  if (Number.isFinite(min) && Number.isFinite(max)) return `${field} must be between ${min} and ${max}`;
  if (Number.isFinite(min)) return `${field} must be at least ${min}`;
  return `${field} must be at most ${max}`;
}

export function reqInt(v, field, { min = -Infinity, max = Infinity } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n)) throw badRequest(`${field} must be a whole number`);
  if (n < min || n > max) throw badRequest(rangeMsg(field, min, max));
  return n;
}

export function reqNum(v, field, { min = -Infinity, max = Infinity } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw badRequest(`${field} must be a number`);
  if (n < min || n > max) throw badRequest(rangeMsg(field, min, max));
  return n;
}

export const optInt = (v, field, opts) => (isBlank(v) ? null : reqInt(v, field, opts));

export const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

export const idParam = (v) => reqInt(Number(v), 'id', { min: 1 });

export function dateParam(v) {
  if (isBlank(v)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest('Dates must be YYYY-MM-DD');
  return v;
}
