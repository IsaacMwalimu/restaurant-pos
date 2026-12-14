// Demo mode: used for the public online demo (on Vercel, or with POS_DEMO=1).
// The database lives in a temporary folder, so it starts fresh with the sample menu
// whenever the server restarts. A few actions that could lock other visitors out are switched off.
import { q } from './db.js';

export const DEMO = process.env.POS_DEMO === '1' || !!process.env.VERCEL;

// Sample menu photos, served from public/demo-photos.
const PHOTOS = {
  'Beef Burger': 'item-1-364edb9a.jpg',
  'Chicken Burger': 'item-2-b369b350.jpg',
  'Fish & Chips': 'item-3-ab727d2c.jpg',
  'Beef Stew & Rice': 'item-4-d27ca2ac.jpg',
  'Grilled Chicken (Quarter)': 'item-5-3b8c234b.jpg',
  'Grilled Fish': 'item-6-ac80da4c.jpg',
  'Chips': 'item-7-8cb40777.jpg',
  'Rice': 'item-8-8f099c50.jpg',
  'Side Salad': 'item-9-82c4e3da.jpg',
  'Coffee': 'item-10-6679ce67.jpg',
  'Tea': 'item-11-0df57bd3.jpg',
  'Soda 500ml': 'item-12-5b4984b0.jpg',
  'Water 500ml': 'item-13-667f02ea.jpg',
  'Fresh Juice': 'item-14-f84338e0.jpg',
  'Chocolate Cake': 'item-15-4f34195b.jpg',
  'Ice Cream': 'item-16-4c24a86d.jpg',
};
export const DEMO_PHOTO_FILES = new Set(Object.values(PHOTOS));

export function seedDemoPhotos() {
  for (const [name, file] of Object.entries(PHOTOS)) {
    q.run('UPDATE menu_items SET image = ? WHERE name = ? AND image IS NULL', file, name);
  }
}

const off = (res) => res.status(403).json({ error: 'This is switched off in the online demo' });

/** Blocks actions that would lock other demo visitors out. Mounted on /api. */
export function demoGuard(req, res, next) {
  const p = req.path;
  if (req.method === 'POST' && (p === '/auth/change-pin' || p.startsWith('/backups/restore') || p === '/system/restart')) return off(res);
  if (req.method === 'PATCH' && /^\/users\/\d+$/.test(p)) {
    const b = req.body || {};
    if (b.pin || b.active === false || b.active === 0 || b.role !== undefined) return off(res);
  }
  next();
}
