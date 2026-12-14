// First-run data: an admin login plus a small sample menu so the POS is usable
// straight away. Everything here can be edited or hidden from the back office.
import { q, tx } from './db.js';
import { hashPin } from './auth.js';
import { moveStock } from './orders.js';

export function seedIfEmpty() {
  const { n } = q.get('SELECT COUNT(*) AS n FROM users');
  if (n > 0) return false;

  tx(() => {
    q.run("INSERT INTO users (name, role, pin_hash) VALUES ('Admin', 'admin', ?)", hashPin('1234'));

    for (let i = 1; i <= 10; i++) {
      q.run('INSERT INTO dining_tables (name, seats, sort) VALUES (?, ?, ?)', `T${i}`, i <= 6 ? 4 : 6, i);
    }

    const stock = {};
    for (const [name, unit, qty, reorder, cost] of [
      ['Burger buns', 'pcs', 60, 15, 2000],
      ['Beef patties', 'pcs', 40, 10, 9000],
      ['Chicken breasts', 'pcs', 30, 8, 15000],
      ['Fish fillets', 'pcs', 20, 6, 18000],
      ['Potatoes', 'kg', 25, 5, 8000],
      ['Rice', 'kg', 15, 4, 16000],
      ['Coffee beans', 'kg', 2, 0.5, 120000],
      ['Milk', 'L', 20, 5, 6000],
      ['Soda 500ml', 'bottles', 48, 12, 5500],
      ['Water 500ml', 'bottles', 48, 12, 3000],
    ]) {
      const r = q.run(
        'INSERT INTO stock_items (name, unit, qty, reorder_level, cost_cents) VALUES (?, ?, 0, ?, ?)',
        name, unit, reorder, cost,
      );
      moveStock(r.id, qty, 'opening', null, 1);
      stock[name] = r.id;
    }

    const categories = [
      ['Mains', '#d9480f'],
      ['Grill', '#c2255c'],
      ['Sides', '#e67700'],
      ['Hot drinks', '#795548'],
      ['Cold drinks', '#1971c2'],
      ['Desserts', '#9c36b5'],
    ];
    const cat = {};
    categories.forEach(([name, color], i) => {
      cat[name] = q.run('INSERT INTO categories (name, color, sort) VALUES (?, ?, ?)', name, color, i).id;
    });

    // [category, name, price, sent to kitchen?, recipe]
    const items = [
      ['Mains', 'Beef Burger', 700, 1, { 'Burger buns': 1, 'Beef patties': 1 }],
      ['Mains', 'Chicken Burger', 650, 1, { 'Burger buns': 1, 'Chicken breasts': 1 }],
      ['Mains', 'Fish & Chips', 850, 1, { 'Fish fillets': 1, Potatoes: 0.3 }],
      ['Mains', 'Beef Stew & Rice', 600, 1, { Rice: 0.2 }],
      ['Grill', 'Grilled Chicken (Quarter)', 550, 1, { 'Chicken breasts': 1 }],
      ['Grill', 'Grilled Fish', 900, 1, { 'Fish fillets': 1 }],
      ['Sides', 'Chips', 250, 1, { Potatoes: 0.25 }],
      ['Sides', 'Rice', 150, 1, { Rice: 0.15 }],
      ['Sides', 'Side Salad', 200, 1, {}],
      ['Hot drinks', 'Coffee', 200, 1, { 'Coffee beans': 0.018, Milk: 0.15 }],
      ['Hot drinks', 'Tea', 120, 1, { Milk: 0.1 }],
      ['Cold drinks', 'Soda 500ml', 100, 0, { 'Soda 500ml': 1 }],
      ['Cold drinks', 'Water 500ml', 80, 0, { 'Water 500ml': 1 }],
      ['Cold drinks', 'Fresh Juice', 250, 1, {}],
      ['Desserts', 'Chocolate Cake', 350, 1, {}],
      ['Desserts', 'Ice Cream', 300, 1, {}],
    ];
    q.run("INSERT INTO suppliers (name, phone, note) VALUES ('Fresh Farm Produce', '0700 000 000', 'Vegetables & potatoes — sample supplier')");
    q.run("INSERT INTO suppliers (name, phone, note) VALUES ('City Beverages', '0711 000 000', 'Sodas & water — sample supplier')");

    items.forEach(([c, name, price, kitchen, recipe], i) => {
      const id = q.run(
        'INSERT INTO menu_items (category_id, name, price_cents, kitchen, sort) VALUES (?, ?, ?, ?, ?)',
        cat[c], name, price * 100, kitchen, i,
      ).id;
      for (const [ing, qty] of Object.entries(recipe)) {
        q.run('INSERT INTO recipes (menu_item_id, stock_item_id, qty) VALUES (?, ?, ?)', id, stock[ing], qty);
      }
    });
  });
  return true;
}

const SAMPLE_ICONS = {
  'Beef Burger': '🍔', 'Chicken Burger': '🍔', 'Fish & Chips': '🐟', 'Beef Stew & Rice': '🍛',
  'Grilled Chicken (Quarter)': '🍗', 'Grilled Fish': '🐠', Chips: '🍟', Rice: '🍚', 'Side Salad': '🥗',
  Coffee: '☕', Tea: '🫖', 'Soda 500ml': '🥤', 'Water 500ml': '💧', 'Fresh Juice': '🧃',
  'Chocolate Cake': '🍰', 'Ice Cream': '🍨',
};

/**
 * Adds the sample emoji, favourites and option groups to the sample menu.
 * Only touches items that still have their sample names and no icon of their own.
 */
export function seedSampleExtras() {
  const byName = (n) => q.get('SELECT id FROM menu_items WHERE name = ?', n);
  if (!byName('Beef Burger') || !byName('Coffee')) return;
  tx(() => {
    for (const [name, icon] of Object.entries(SAMPLE_ICONS)) {
      q.run('UPDATE menu_items SET icon = ? WHERE name = ? AND icon IS NULL', icon, name);
    }
    if (!q.get('SELECT 1 FROM menu_items WHERE favourite = 1')) {
      q.run("UPDATE menu_items SET favourite = 1 WHERE name IN ('Beef Burger', 'Chips', 'Coffee', 'Soda 500ml', 'Grilled Chicken (Quarter)', 'Tea')");
    }
    if (q.get('SELECT 1 FROM modifier_groups')) return;
    const group = (name, min, max, mods, items) => {
      const gid = q.run('INSERT INTO modifier_groups (name, min_select, max_select) VALUES (?, ?, ?)', name, min, max).id;
      mods.forEach(([n, p], i) => q.run('INSERT INTO modifiers (group_id, name, price_cents, sort) VALUES (?, ?, ?, ?)', gid, n, p * 100, i));
      for (const it of items) {
        const row = byName(it);
        if (row) q.run('INSERT OR IGNORE INTO menu_item_modifier_groups (menu_item_id, group_id, sort) VALUES (?, ?, ?)', row.id, gid, 0);
      }
    };
    group('Size', 1, 1, [['Regular', 0], ['Large', 80]], ['Coffee', 'Tea', 'Fresh Juice']);
    group('Milk', 0, 1, [['Whole milk', 0], ['No milk', 0], ['Oat milk', 50]], ['Coffee', 'Tea']);
    group('Burger extras', 0, 0, [['Extra cheese', 80], ['Bacon', 120], ['Extra patty', 250], ['No onions', 0]], ['Beef Burger', 'Chicken Burger']);
    group('Spice level', 1, 1, [['Mild', 0], ['Medium', 0], ['Hot', 0], ['Pili pili', 0]], ['Grilled Chicken (Quarter)', 'Grilled Fish']);
    group('Ice cream flavour', 1, 2, [['Vanilla', 0], ['Chocolate', 0], ['Strawberry', 0]], ['Ice Cream']);
  });
}

/**
 * Sample option ingredients and a paused example happy hour, for the sample menu only.
 * Does nothing once any option has ingredients or any deal exists.
 */
export function seedSampleV3() {
  tx(() => {
    if (!q.get('SELECT 1 FROM modifier_recipes')) {
      const link = (group, mod, stockName, qty) => {
        const m = q.get('SELECT m.id FROM modifiers m JOIN modifier_groups g ON g.id = m.group_id WHERE g.name = ? AND m.name = ?', group, mod);
        const s = q.get('SELECT id FROM stock_items WHERE name = ?', stockName);
        if (m && s) q.run('INSERT OR IGNORE INTO modifier_recipes (modifier_id, stock_item_id, qty) VALUES (?, ?, ?)', m.id, s.id, qty);
      };
      link('Burger extras', 'Extra patty', 'Beef patties', 1);
      link('Size', 'Large', 'Milk', 0.05);
      link('Milk', 'No milk', 'Milk', -0.15);
    }
    if (!q.get('SELECT 1 FROM promotions')) {
      const cat = q.get("SELECT id FROM categories WHERE name = 'Cold drinks'");
      if (cat) {
        const id = q.run(
          `INSERT INTO promotions (name, kind, value, days, start_time, end_time, active)
           VALUES ('Happy hour', 'percent', 20, '12345', '17:00', '19:00', 0)`,
        ).id;
        q.run("INSERT INTO promotion_targets (promotion_id, kind, target_id) VALUES (?, 'category', ?)", id, cat.id);
      }
    }
  });
}
