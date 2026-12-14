# Restaurant POS

A point of sale for restaurants and cafés. It runs on one computer and opens in a web browser. Tablets and phones on the same Wi-Fi can use it too. It needs no internet connection: fonts, icons and charts are all built in.

## Online demo

Try it at **https://restaurant-pos-demo.vercel.app**: tap **Admin** and use PIN **1234**. The demo keeps its data in a temporary folder, so it resets from time to time, and changing PINs or restoring backups is switched off there. Demo mode turns on by itself on Vercel, or with `POS_DEMO=1`.

## Start it

Needs **Node.js 22.13 or newer**.

- **Windows:** double-click `start-pos.bat`. It installs what it needs the first time, starts the server and opens the browser. Keep its window open while you trade.
- **Any OS:** `npm install`, then `npm start`.

On first run, log in as **Admin** with PIN **1234**. Change it straight away: tap your name at the bottom of the left rail, then **Change my PIN**.

To use the POS from tablets or phones, open the "On your network" address the server prints, for example `http://192.168.1.20:3000`. If devices can't connect, allow Node.js through Windows Firewall on private networks.

## First-time setup checklist

1. **Settings → Business & tax:** name, address, tax PIN, currency, and VAT rate (default KES and 16% included in prices).
2. **Settings → Till & cash:** your notes and coins for counting the drawer, and the printing options.
3. **Settings → Tables:** rename, add or hide tables.
4. **Stock:** replace the sample ingredients with your own, with unit costs.
5. **Menu:** replace the sample dishes. For each dish, set an emoji or photo, mark favourites, tick its option groups, and link a recipe so stock and food cost are tracked.
6. **Purchases → Suppliers:** add the people you buy from.
7. **Staff:** add everyone, with their own PIN and role.
8. **Customers:** set a credit limit for anyone allowed to buy on account. A limit of 0 means no credit.

## Features

### Front of house
- **Table floor:** shows each table's state (free, seated, or with items not yet sent), the time seated, and the running total. A table can hold several bills.
- **Fast ordering:**
  - Tiles show photos or emoji, with Favourites first. The sample dishes come with free-licence photos (credits in `PHOTO-CREDITS.md`). Replace them with photos of your own food under **Menu → edit an item → Replace photo**. On a phone or tablet that button can open the camera.
  - Type a number before tapping an item to add that many.
  - Search with `/`; Enter adds the first match.
- **Options & extras:** sizes, extras, doneness and so on, with extra charges. Groups can be required or optional, with minimum and maximum choices.
  - Each option can use stock of its own (e.g. **Extra patty** uses one beef patty). Use a minus quantity when an option uses less (e.g. **No milk** uses 0.15 L less milk). Set it under **Menu → Option groups → Edit → Stock**.
- **Deals & happy hour** (**Menu → Deals & happy hour**):
  - **Percent off**, a **special price**, or **buy X, get Y free** (the cheapest ones are free).
  - Each deal applies to whole categories or single items, on chosen days, between set times (a window can run past midnight), and optionally between two dates.
  - Deals switch on and off by themselves. Tiles on the till show the deal price while a deal runs. Items keep the price they were rung up at, even after the deal ends.
- **Service charge:** an optional percentage added to the bill before tax. It can apply to dine-in only, or only to parties above a set size (**Settings → Till & cash**). A manager can remove it from a single bill.
- **Tips:** when paying by card, M-Pesa or cash, add 5%, 10%, 15% or any amount. With cash, **Keep as tip** turns the change into a tip. Tips are kept separate from sales. They are shown per waiter on the Cash screen and the X/Z report, so they can be shared out.
- **Kitchen:** sent items show on the **Kitchen** screen, oldest first, with options and notes. Tickets are colour-coded by waiting time and a chime plays for new ones. Kitchen tickets can also be printed.
- **Split & move:**
  - Move whole items or part quantities onto a new bill at the same table, to another table, or onto any open bill.
  - Merge two bills into one.
  - In the payment dialog, split a bill equally between 2–6 people.
- **Payments:** cash (with quick amounts and change), M-Pesa (transaction code required), card, and on account (within the customer's credit limit). Methods can be mixed on one bill.
- **Manager approval:** voiding sent items or bills, discounts, removing the service charge, removing payments, cash out and closing a shift all ask for a manager PIN on the spot.

### Cash drawer (Cash)
- Open a shift with the starting float. Cash sales and credit repayments are counted against it automatically.
- Record **cash in** and **cash out**. Refunds and expenses paid from the till come out of the drawer automatically.
- Close the shift by counting notes and coins. The POS shows whether the drawer is **over or short** and prints a **Z report**. An **X report** is available mid-shift.

### Back office
- **Dashboard:**
  - sales today compared with the same time yesterday
  - 30-day sales trend, and sales by hour (today against yesterday)
  - payment mix and best sellers
  - stock running low, and month-to-date profit
- **Stock:** levels, receiving, waste, counts, full history, and stock value at cost.
- **Purchases:**
  - Purchase orders run draft → ordered → received.
  - **From low stock** fills an order automatically.
  - Receiving adds the stock and updates unit costs (weighted average).
  - You can track which suppliers have been paid.
- **Expenses:** rent, wages, gas and so on, by category. They can be paid from the till drawer.
- **Audit log** (managers):
  - **Recorded:** logins and wrong PINs, removed and voided items, discounts, removed service charges, removed payments, voids and refunds, bills printed and receipts reprinted, cash in and out, shift counts (shortages are flagged), price and menu changes, deals, stock write-offs and counts, and staff and settings changes.
  - **Detail:** each entry shows who did it, who approved it, the amount, and which device it came from.
  - **Filtering:** filter by date, type, staff member or bill number, or show **Warnings** only.
  - **Patterns:** a per-staff summary helps spot patterns.
  - **Per bill:** each bill's history also appears in its order details.
  - **Protected:** entries cannot be edited or deleted.
- **Reports:**
  - **Sales:** totals, tax, discounts and deals, service charge, tips, payment methods, best sellers, categories, staff, deals used, voids, expected cash.
  - **Profit:** sales minus ingredients used, waste and expenses. Dishes sold without a recipe are flagged, because their cost is unknown.
  - **Export data:** CSV files for Excel or Google Sheets (orders, items sold, payments, expenses, purchases, stock, customers).

### Appearance
- **Light and dark themes**, chosen per device: tap your name on the rail, or use **Settings → Appearance**.
- The current order is shown as a paper docket. It stays light in dark mode, so it is always easy to read.

## Roles

| Role | Can do |
|---|---|
| Cashier | Tables, orders, payments, kitchen screen, cash drawer, customers and repayments |
| Manager | Everything above, plus voids, discounts, removing the service charge, cash out, closing shifts, dashboard, menu and deals, stock, purchases, expenses, reports, audit log and tables |
| Admin | Everything, plus staff accounts, business settings and backups |

## Backups

- **Automatic:** a copy of the database is saved every day in `data/backups` (the last 14 days are kept; you can change this in Settings → Backups).
- **Download a backup:** go to **Settings → Backups → Download backup**. Keep copies **off this computer** too (USB drive, email, cloud folder).
- **Restore:** in **Settings → Backups**, choose a `.db` file, then **Restart now**. Your current data is saved as a "Before restore" copy first. Restart only works when the POS was started with `start-pos.bat`; otherwise stop and start it yourself.

Everything lives in the `data` folder: `pos.db` (the database), `backups/`, and `uploads/` (menu photos).

## Printing

Receipts, bills, kitchen tickets, purchase orders and X/Z reports are formatted for **80mm thermal printers** and print through the browser. Set the thermal printer as the default printer. To skip the print dialog on a dedicated till:

```
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk --kiosk-printing http://localhost:3000
```

## Keyboard shortcuts (order screen)

| Key | Action |
|---|---|
| `0`–`9` | Quantity for the next item tapped |
| `/` | Search the menu |
| `F2` / `F3` / `F4` / `F6` | Send to kitchen / print bill / pay / split or move |
| `Esc` | Clear quantity, close dialog, or back to tables |
| `?` | Show all shortcuts |

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `HOST` | `0.0.0.0` | Use `127.0.0.1` to allow this computer only |
| `POS_DATA_DIR` | `./data` | Where the database, backups and photos are stored |

## Project layout

```
server.js              Express server: startup, daily backups, static files
src/db.js              SQLite (built-in node:sqlite), schema and versioned migrations
src/orders.js          Orders: totals and tax, modifiers, payments, split/move/merge, stock, shifts
src/auth.js            PIN hashing, sessions, roles, manager-PIN approval
src/routes/            REST API: orders, catalog, stock, customers, shifts, purchases, expenses, reports, system
src/seed.js            First-run admin and sample menu
public/                Browser app (plain ES modules, no build step)
  css/app.css          Design tokens (light + dark) and components
  js/charts.js         SVG charts
  js/icons.js          Inline icon set
  js/views/            One file per screen
  fonts/               Manrope and Bricolage Grotesque (SIL Open Font License)
```

Money is stored as whole cents. Times are stored in the server computer's local time. Database upgrades run automatically on startup, and existing data is kept.
