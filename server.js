import express from 'express';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB_PATH, UPLOAD_DIR, migratedFrom } from './src/db.js';
import { sessionMiddleware, purgeExpiredSessions } from './src/auth.js';
import { HttpError } from './src/http.js';
import { audit } from './src/audit.js';
import { api } from './src/routes/index.js';
import { autoBackup } from './src/routes/system.js';
import { seedIfEmpty, seedSampleExtras, seedSampleV3 } from './src/seed.js';
import { DEMO, demoGuard, seedDemoPhotos, DEMO_PHOTO_FILES } from './src/demo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
// 0.0.0.0 lets tablets/phones on the same network use the POS. Set HOST=127.0.0.1 to keep it to this PC.
const HOST = process.env.HOST || '0.0.0.0';

const seeded = seedIfEmpty();
if (seeded || migratedFrom < 2) seedSampleExtras();
if (seeded || migratedFrom < 3) seedSampleV3();
if (DEMO) seedDemoPhotos();
purgeExpiredSessions();

// Daily safety copy of the database (see Settings → Backups).
const runBackup = () => {
  try {
    autoBackup();
  } catch (err) {
    console.error('  Automatic backup failed:', err.message);
  }
};
runBackup();
setInterval(runBackup, 60 * 60 * 1000).unref();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use((req, _res, next) => {
  req.body ??= {};
  next();
});
app.use(sessionMiddleware);

app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
if (DEMO) app.use('/api', demoGuard);
app.use('/api', api);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Demo: the sample menu photos are served from public/demo-photos.
if (DEMO) {
  app.get('/uploads/:name', (req, res, next) =>
    DEMO_PHOTO_FILES.has(req.params.name) ? res.redirect(301, `/demo-photos/${req.params.name}`) : next());
}
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', fallthrough: false }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.audit) {
    try {
      audit(req, err.audit.action, err.audit.summary, err.audit.extra);
    } catch (e) {
      console.error('  Could not write audit entry:', e.message);
    }
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code, ...(err.details || {}) });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server' });
});

// On Vercel the app is exported and run as a function; locally it listens on a port.
export default app;

if (!process.env.VERCEL) app.listen(PORT, HOST, () => {
  console.log('\n  Restaurant POS is running\n');
  console.log(`  On this computer:  http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    for (const addrs of Object.values(os.networkInterfaces())) {
      for (const a of addrs || []) {
        if (a.family === 'IPv4' && !a.internal) console.log(`  On your network:   http://${a.address}:${PORT}`);
      }
    }
  }
  console.log(`  Database:          ${DB_PATH}`);
  if (seeded) console.log('\n  First run: log in as "Admin" with PIN 1234, then change it.');
  console.log('\n  Keep this window open while the POS is in use.\n');
  // `--open` launches the browser only once the server is ready to answer.
  if (process.argv.includes('--open')) openBrowser(`http://localhost:${PORT}`);
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use — the POS may already be running.`);
    console.error(`  Open http://localhost:${PORT} in your browser, or close the other window first.\n`);
    if (process.argv.includes('--open')) openBrowser(`http://localhost:${PORT}`);
  } else {
    console.error('\n  Could not start the server:', err.message, '\n');
  }
  process.exitCode = 1;
});

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: process.platform === 'win32' }).unref();
  } catch {
    console.log(`  Open ${url} in your browser.`);
  }
}
