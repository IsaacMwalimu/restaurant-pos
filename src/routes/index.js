import { Router } from 'express';
import { requireAuth, requireRole } from '../auth.js';
import { idParam } from '../http.js';
import { kitchenQueue, bumpKitchen } from '../orders.js';
import authRoutes from './auth.js';
import orderRoutes from './orders.js';
import { bootstrap, menu, tables } from './catalog.js';
import stockRoutes from './stock.js';
import customerRoutes from './customers.js';
import reportRoutes from './reports.js';
import shiftRoutes from './shifts.js';
import expenseRoutes from './expenses.js';
import { suppliers, purchases } from './purchases.js';
import { system } from './system.js';
import { users, settings } from './admin.js';
import auditRoutes from './audit.js';

export const api = Router();

api.use('/auth', authRoutes);

// Everything below needs a logged-in user.
api.use(requireAuth);

api.get('/bootstrap', bootstrap);
api.use('/orders', orderRoutes);
api.use('/customers', customerRoutes);
api.use('/shifts', shiftRoutes);

api.get('/kitchen', (_req, res) => res.json(kitchenQueue()));
api.post('/kitchen/:orderId/bump', (req, res) => {
  bumpKitchen(idParam(req.params.orderId), req.body.item_id ? idParam(req.body.item_id) : null);
  res.json({ ok: true });
});

api.use('/menu', requireRole('manager'), menu);
api.use('/tables', requireRole('manager'), tables);
api.use('/stock', requireRole('manager'), stockRoutes);
api.use('/reports', requireRole('manager'), reportRoutes);
api.use('/suppliers', requireRole('manager'), suppliers);
api.use('/purchases', requireRole('manager'), purchases);
api.use('/expenses', requireRole('manager'), expenseRoutes);
api.use('/audit', requireRole('manager'), auditRoutes);
api.use('/users', requireRole('admin'), users);
api.use('/settings', requireRole('admin'), settings);
api.use('/', system);
