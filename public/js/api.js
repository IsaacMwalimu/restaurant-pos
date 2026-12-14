import { askPin } from './ui.js';

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.code = data?.code;
    this.data = data;
  }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('Cannot reach the POS server. Is it running?', 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/login')) onUnauthorized();
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}

/**
 * Like api(), but if the server says manager approval is needed, asks for a
 * manager PIN and retries. Rejects with { cancelled: true } if the user cancels.
 */
export async function withApproval(method, url, body = {}) {
  for (;;) {
    try {
      return await api(method, url, body);
    } catch (err) {
      if (err.code !== 'OVERRIDE_REQUIRED') throw err;
      const pin = await askPin(err.message);
      if (pin === null) throw Object.assign(new Error('Cancelled'), { cancelled: true });
      body = { ...body, override_pin: pin };
    }
  }
}
