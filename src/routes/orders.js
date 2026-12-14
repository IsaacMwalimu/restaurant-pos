import { Router } from 'express';
import { idParam } from '../http.js';
import { authorize } from '../auth.js';
import * as svc from '../orders.js';
import { audit } from '../audit.js';

const r = Router();

r.get('/open', (_req, res) => res.json(svc.listOpen()));
r.get('/', (req, res) => res.json(svc.history(req.query)));
r.get('/:id', (req, res) => res.json(svc.loadOrder(idParam(req.params.id))));

r.post('/', (req, res) => res.status(201).json(svc.createOrder(req.body, req.user)));
r.patch('/:id', (req, res) => res.json(svc.updateOrder(idParam(req.params.id), req.body)));
r.delete('/:id', (req, res) => {
  svc.deleteEmptyOrder(idParam(req.params.id), req);
  res.json({ ok: true });
});

r.post('/:id/items', (req, res) => res.json(svc.addItem(idParam(req.params.id), req.body, req.user)));
r.patch('/:id/items/:itemId', (req, res) =>
  res.json(svc.updateItem(idParam(req.params.id), idParam(req.params.itemId), req.body)),
);
r.post('/:id/items/:itemId/remove', (req, res) =>
  res.json(
    svc.removeItem(idParam(req.params.id), idParam(req.params.itemId), req.body, () =>
      authorize(req, 'manager', 'Voiding an item sent to the kitchen'), req,
    ),
  ),
);

r.post('/:id/send', (req, res) => res.json(svc.sendToKitchen(idParam(req.params.id))));

r.post('/:id/discount', (req, res) =>
  res.json(svc.setDiscount(idParam(req.params.id), req.body, () => authorize(req, 'manager', 'A discount'), req)),
);

r.post('/:id/service', (req, res) =>
  res.json(svc.setServiceCharge(idParam(req.params.id), req.body, () => authorize(req, 'manager', 'Removing the service charge'), req)),
);

// The till reports printing so reprints show up in the audit log.
r.post('/:id/printed', (req, res) => {
  const id = idParam(req.params.id);
  const o = svc.loadOrder(id);
  const kind = req.body.kind === 'receipt' ? 'receipt' : 'bill';
  if (kind === 'receipt') {
    audit(req, 'order.receipt_reprinted', `Reprinted the receipt for bill #${id}`, { order_id: id, amount_cents: o.total_cents });
  } else {
    audit(req, 'order.bill_printed', `Printed bill #${id} at ${(o.total_cents / 100).toFixed(2)}`, { order_id: id, amount_cents: o.total_cents });
  }
  res.json({ ok: true });
});

r.post('/:id/payments', (req, res) => res.json(svc.addPayment(idParam(req.params.id), req.body, req.user)));
r.post('/:id/payments/:pid/remove', (req, res) =>
  res.json(
    svc.removePayment(idParam(req.params.id), idParam(req.params.pid), () =>
      authorize(req, 'manager', 'Removing a payment'), req,
    ),
  ),
);
r.post('/:id/close', (req, res) => res.json(svc.closeZero(idParam(req.params.id), req.user)));

r.post('/:id/move-items', (req, res) => res.json(svc.moveItems(idParam(req.params.id), req.body, req.user, req)));
r.post('/:id/merge', (req, res) => res.json(svc.mergeOrders(idParam(req.params.id), req.body, req)));

r.post('/:id/void', (req, res) =>
  res.json(
    svc.voidOrder(idParam(req.params.id), req.body, () => authorize(req, 'manager', 'Voiding an order'), req.user, req),
  ),
);

export default r;
