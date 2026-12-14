// SQLite access using Node's built-in driver (no native build tools needed).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// On Vercel the only writable folder is /tmp, so the online demo keeps its data there.
export const DATA_DIR = path.resolve(process.env.POS_DATA_DIR || (process.env.VERCEL ? '/tmp/pos-data' : path.join(process.cwd(), 'data')));
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
for (const dir of [DATA_DIR, BACKUP_DIR, UPLOAD_DIR]) fs.mkdirSync(dir, { recursive: true });
export const DB_PATH = path.join(DATA_DIR, 'pos.db');
export const RESTORE_PENDING = path.join(DATA_DIR, 'restore-pending.db');

// A restore uploaded earlier is swapped in before the database is opened.
if (fs.existsSync(RESTORE_PENDING)) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  if (fs.existsSync(DB_PATH)) fs.renameSync(DB_PATH, path.join(BACKUP_DIR, `pre-restore-${stamp}.db`));
  for (const ext of ['-wal', '-shm']) fs.rmSync(DB_PATH + ext, { force: true });
  fs.renameSync(RESTORE_PENDING, DB_PATH);
  console.log('  Restored the database from the uploaded backup.');
}

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

// All timestamps are stored as local time strings: 'YYYY-MM-DD HH:MM:SS'.
export const NOW = "datetime('now','localtime')";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('cashier','manager','admin')),
  pin_hash   TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  color  TEXT NOT NULL DEFAULT '#868e96',
  sort   INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS menu_items (
  id          INTEGER PRIMARY KEY,
  category_id INTEGER REFERENCES categories(id),
  name        TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  kitchen     INTEGER NOT NULL DEFAULT 1,
  active      INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS stock_items (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  unit          TEXT NOT NULL DEFAULT 'pcs',
  qty           REAL NOT NULL DEFAULT 0,
  reorder_level REAL NOT NULL DEFAULT 0,
  cost_cents    INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- How much of each stock item one portion of a menu item uses.
CREATE TABLE IF NOT EXISTS recipes (
  menu_item_id  INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id),
  qty           REAL NOT NULL CHECK (qty > 0),
  PRIMARY KEY (menu_item_id, stock_item_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id            INTEGER PRIMARY KEY,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id),
  change        REAL NOT NULL,
  qty_after     REAL NOT NULL,
  reason        TEXT NOT NULL,
  order_id      INTEGER,
  user_id       INTEGER,
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS stock_movements_item ON stock_movements(stock_item_id, id);
CREATE INDEX IF NOT EXISTS stock_movements_order ON stock_movements(order_id);

CREATE TABLE IF NOT EXISTS dining_tables (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  seats  INTEGER NOT NULL DEFAULT 4,
  sort   INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

-- credit_limit_cents = 0 means the customer may not buy on account.
CREATE TABLE IF NOT EXISTS customers (
  id                 INTEGER PRIMARY KEY,
  name               TEXT NOT NULL,
  phone              TEXT,
  credit_limit_cents INTEGER NOT NULL DEFAULT 0,
  note               TEXT,
  active             INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS orders (
  id              INTEGER PRIMARY KEY,
  type            TEXT NOT NULL CHECK (type IN ('dine_in','takeaway')),
  table_id        INTEGER REFERENCES dining_tables(id),
  label           TEXT,
  guests          INTEGER,
  customer_id     INTEGER REFERENCES customers(id),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  user_id         INTEGER NOT NULL REFERENCES users(id),
  subtotal_cents  INTEGER NOT NULL DEFAULT 0,
  discount_type   TEXT CHECK (discount_type IN ('percent','amount')),
  discount_value  INTEGER NOT NULL DEFAULT 0,
  discount_reason TEXT,
  discount_by     INTEGER,
  discount_cents  INTEGER NOT NULL DEFAULT 0,
  tax_cents       INTEGER NOT NULL DEFAULT 0,
  total_cents     INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  closed_at       TEXT,
  closed_by       INTEGER,
  voided_at       TEXT,
  voided_by       INTEGER,
  void_reason     TEXT
);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS orders_closed ON orders(closed_at);

CREATE TABLE IF NOT EXISTS order_items (
  id              INTEGER PRIMARY KEY,
  order_id        INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id    INTEGER REFERENCES menu_items(id),
  name            TEXT NOT NULL,
  price_cents     INTEGER NOT NULL,
  qty             INTEGER NOT NULL CHECK (qty > 0),
  note            TEXT,
  kitchen         INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','void')),
  user_id         INTEGER,
  created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  sent_at         TEXT,
  kitchen_done_at TEXT,
  voided_by       INTEGER,
  void_reason     TEXT
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS order_items_kitchen ON order_items(status, kitchen, kitchen_done_at);

CREATE TABLE IF NOT EXISTS payments (
  id             INTEGER PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method         TEXT NOT NULL CHECK (method IN ('cash','card','mobile','account')),
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  tendered_cents INTEGER,
  change_cents   INTEGER NOT NULL DEFAULT 0,
  reference      TEXT,
  customer_id    INTEGER REFERENCES customers(id),
  user_id        INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS payments_order ON payments(order_id);

-- Customer credit ledger: positive = customer owes more, negative = paid down.
CREATE TABLE IF NOT EXISTS account_transactions (
  id           INTEGER PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id),
  amount_cents INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('charge','repayment','reversal','adjustment')),
  method       TEXT,
  reference    TEXT,
  order_id     INTEGER,
  payment_id   INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  user_id      INTEGER,
  note         TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS account_tx_customer ON account_transactions(customer_id, id);
`;

db.exec(SCHEMA);

// ---- Migrations ---------------------------------------------------------------
// Each entry upgrades the schema by one version. Never edit a released entry;
// append a new one instead.
const MIGRATIONS = {
  2: `
    ALTER TABLE menu_items ADD COLUMN icon TEXT;
    ALTER TABLE menu_items ADD COLUMN image TEXT;
    ALTER TABLE menu_items ADD COLUMN favourite INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE order_items ADD COLUMN modifiers TEXT;
    ALTER TABLE order_items ADD COLUMN mod_key TEXT;
    ALTER TABLE stock_movements ADD COLUMN cost_cents INTEGER;
    ALTER TABLE payments ADD COLUMN shift_id INTEGER;
    ALTER TABLE account_transactions ADD COLUMN shift_id INTEGER;
    UPDATE stock_movements SET cost_cents = (SELECT cost_cents FROM stock_items s WHERE s.id = stock_movements.stock_item_id);

    -- Choices and extras a menu item can be ordered with ("Size", "Extras", "Doneness").
    CREATE TABLE modifier_groups (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      min_select INTEGER NOT NULL DEFAULT 0,
      max_select INTEGER NOT NULL DEFAULT 1,   -- 0 = no limit
      sort       INTEGER NOT NULL DEFAULT 0,
      active     INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE modifiers (
      id          INTEGER PRIMARY KEY,
      group_id    INTEGER NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      price_cents INTEGER NOT NULL DEFAULT 0,
      sort        INTEGER NOT NULL DEFAULT 0,
      active      INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE menu_item_modifier_groups (
      menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
      group_id     INTEGER NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
      sort         INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (menu_item_id, group_id)
    );

    -- Cash drawer shifts.
    CREATE TABLE shifts (
      id                  INTEGER PRIMARY KEY,
      status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      opened_by           INTEGER NOT NULL REFERENCES users(id),
      opened_at           TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      opening_float_cents INTEGER NOT NULL DEFAULT 0,
      closed_by           INTEGER REFERENCES users(id),
      closed_at           TEXT,
      expected_cents      INTEGER,
      counted_cents       INTEGER,
      note                TEXT
    );
    CREATE TABLE cash_movements (
      id           INTEGER PRIMARY KEY,
      shift_id     INTEGER NOT NULL REFERENCES shifts(id),
      type         TEXT NOT NULL CHECK (type IN ('in','out')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      reason       TEXT NOT NULL,
      order_id     INTEGER,
      expense_id   INTEGER,
      user_id      INTEGER,
      approved_by  INTEGER,
      created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX cash_movements_shift ON cash_movements(shift_id);
    CREATE INDEX payments_shift ON payments(shift_id);

    -- Suppliers & purchasing.
    CREATE TABLE suppliers (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      phone      TEXT,
      email      TEXT,
      note       TEXT,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE purchase_orders (
      id          INTEGER PRIMARY KEY,
      supplier_id INTEGER REFERENCES suppliers(id),
      status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','received','cancelled')),
      reference   TEXT,
      note        TEXT,
      total_cents INTEGER NOT NULL DEFAULT 0,
      paid        INTEGER NOT NULL DEFAULT 0,
      created_by  INTEGER,
      created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      ordered_at  TEXT,
      received_at TEXT,
      received_by INTEGER
    );
    CREATE TABLE purchase_items (
      id              INTEGER PRIMARY KEY,
      po_id           INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      stock_item_id   INTEGER NOT NULL REFERENCES stock_items(id),
      qty             REAL NOT NULL CHECK (qty > 0),
      unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0)
    );
    CREATE INDEX purchase_items_po ON purchase_items(po_id);

    -- Running costs (rent, gas, wages...).
    CREATE TABLE expenses (
      id           INTEGER PRIMARY KEY,
      expense_date TEXT NOT NULL,
      category     TEXT NOT NULL,
      description  TEXT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      method       TEXT NOT NULL DEFAULT 'cash',
      supplier_id  INTEGER REFERENCES suppliers(id),
      shift_id     INTEGER,
      user_id      INTEGER,
      created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX expenses_date ON expenses(expense_date);
  `,
  3: `
    -- Who did what: voids, discounts, refunds, price changes, drawer, logins...
    CREATE TABLE audit_log (
      id           INTEGER PRIMARY KEY,
      created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      user_id      INTEGER,
      approved_by  INTEGER,
      action       TEXT NOT NULL,
      severity     TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','notice','warning')),
      summary      TEXT NOT NULL,
      order_id     INTEGER,
      amount_cents INTEGER,
      details      TEXT,
      device       TEXT
    );
    CREATE INDEX audit_created ON audit_log(created_at);
    CREATE INDEX audit_order ON audit_log(order_id);
    CREATE INDEX audit_action ON audit_log(action, created_at);

    -- Service charge on the bill, and tips on payments.
    ALTER TABLE orders ADD COLUMN service_rate REAL NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN service_cents INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN service_waived_by INTEGER;
    ALTER TABLE orders ADD COLUMN promo_cents INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE payments ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0;

    -- Happy hour and other deals.
    CREATE TABLE promotions (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('percent','price','multibuy')),
      value      INTEGER NOT NULL DEFAULT 0,      -- percent off, or the fixed price in cents
      buy_qty    INTEGER NOT NULL DEFAULT 0,      -- multibuy: buy this many...
      free_qty   INTEGER NOT NULL DEFAULT 0,      -- ...and get this many free
      days       TEXT NOT NULL DEFAULT '0123456', -- days of the week it runs (0 = Sunday)
      start_time TEXT,                            -- 'HH:MM', NULL = all day
      end_time   TEXT,
      start_date TEXT,                            -- 'YYYY-MM-DD', NULL = no limit
      end_date   TEXT,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE promotion_targets (
      promotion_id INTEGER NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
      kind         TEXT NOT NULL CHECK (kind IN ('item','category')),
      target_id    INTEGER NOT NULL,
      PRIMARY KEY (promotion_id, kind, target_id)
    );
    ALTER TABLE order_items ADD COLUMN base_price_cents INTEGER;
    ALTER TABLE order_items ADD COLUMN promo_id INTEGER;
    ALTER TABLE order_items ADD COLUMN promo_name TEXT;

    -- Stock an option uses (e.g. "Extra cheese" uses 1 slice; "Oat milk" uses 200 ml oat milk and -200 ml milk).
    CREATE TABLE modifier_recipes (
      modifier_id   INTEGER NOT NULL REFERENCES modifiers(id) ON DELETE CASCADE,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id),
      qty           REAL NOT NULL CHECK (qty != 0),
      PRIMARY KEY (modifier_id, stock_item_id)
    );
  `,
};

export const SCHEMA_VERSION = Math.max(...Object.keys(MIGRATIONS).map(Number));
const startVersion = db.prepare('PRAGMA user_version').get().user_version;
export const migratedFrom = startVersion;
for (let v = Math.max(startVersion, 1) + 1; v <= SCHEMA_VERSION; v++) {
  db.exec('BEGIN');
  try {
    db.exec(MIGRATIONS[v]);
    db.exec(`PRAGMA user_version = ${v}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw new Error(`Database upgrade to version ${v} failed: ${err.message}`);
  }
}
if (startVersion === 0 && SCHEMA_VERSION === 1) db.exec('PRAGMA user_version = 1');

// node:sqlite rejects `undefined` and booleans as parameters; normalise them.
const norm = (params) =>
  params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

export const q = {
  all: (sql, ...params) => stmt(sql).all(...norm(params)),
  get: (sql, ...params) => stmt(sql).get(...norm(params)),
  run: (sql, ...params) => {
    const r = stmt(sql).run(...norm(params));
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  },
};

// Runs fn inside a transaction. Nested calls join the outer transaction.
let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth--;
  }
}

export const round3 = (n) => Math.round(n * 1000) / 1000;
