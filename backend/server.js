require('dotenv').config();

const express = require('express');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');

const connectDB = require('./config/db');
const { startSchedulers, catchUpOnRequest } = require('./utils/scheduler');

const app = express();
const PORT = process.env.PORT || 5000;

// Trust Render's reverse proxy so rate limiting uses real client IPs
app.set('trust proxy', 1);

// Ensure uploads directory exists.
// On Vercel the bundle is read-only — only /tmp is writable — so fall back
// there, and never let a failed mkdir take the whole function down at import.
const defaultUploadPath = process.env.VERCEL ? '/tmp/uploads' : './uploads';
const uploadsPath = path.resolve(process.env.VERCEL ? defaultUploadPath : (process.env.UPLOAD_PATH || defaultUploadPath));
try {
  if (!fs.existsSync(uploadsPath)) {
    fs.mkdirSync(uploadsPath, { recursive: true });
  }
} catch (err) {
  console.warn(`Could not create uploads dir at ${uploadsPath}: ${err.message}`);
}

// ─── STEP 1: SERVE STATIC FILES FIRST (before CORS/rate-limit) ───────────────
// Vite builds with crossorigin attributes, so assets must be served before
// any CORS middleware that could reject same-site Origin headers.

const frontendBuild = path.join(__dirname, '..', 'frontend', 'dist');

if (process.env.NODE_ENV === 'production' && fs.existsSync(frontendBuild)) {
  app.use(express.static(frontendBuild, { index: false }));
  console.log('Serving frontend from:', frontendBuild);
} else if (process.env.NODE_ENV === 'production') {
  console.warn('WARNING: frontend/dist not found at', frontendBuild);
}

// ─── STEP 2: UPLOADS ──────────────────────────────────────────────────────────

app.use('/uploads', express.static(uploadsPath));

// ─── STEP 3: SECURITY + LOGGING ──────────────────────────────────────────────

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'same-site' },
    contentSecurityPolicy: false,
  })
);

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ─── STEP 4: CORS — scoped to /api only ──────────────────────────────────────

// ALLOWED_ORIGINS lets you add hosts from the dashboard without a code change.
const extraOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const allowedOrigins = [
  process.env.FRONTEND_URL,
  process.env.PUBLIC_APP_URL,
  ...extraOrigins,
  'https://ittek-solution.vercel.app',
  'https://dandorsolar.online',
  'https://www.dandorsolar.online',
  'https://ittek-solution-1.onrender.com',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://localhost:8081',
]
  .filter(Boolean)
  .map((o) => o.replace(/\/+$/, ''));

/**
 * The frontend is served by this same Express app on Render/Vercel, so most
 * traffic is same-origin — but browsers still send an Origin header on
 * same-origin POSTs, which the plain allowlist would reject. Compare the
 * Origin against the host the request actually arrived on and let those
 * through, so a new deploy URL never locks the app out of its own API.
 */
const isSameOrigin = (req, origin) => {
  const host = req.get('host');
  if (!host) return false;
  return origin === `https://${host}` || origin === `http://${host}`;
};

const corsDelegate = (req, callback) => {
  const origin = req.headers.origin;
  const base = {
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  };

  // No Origin header: server-to-server, curl, native app — nothing to enforce.
  if (!origin) return callback(null, { ...base, origin: true });

  const normalised = origin.replace(/\/+$/, '');
  if (allowedOrigins.includes(normalised) || isSameOrigin(req, normalised)) {
    return callback(null, { ...base, origin: true });
  }

  return callback(new Error(`CORS: origin not allowed — ${origin}`));
};

app.use('/api', cors(corsDelegate));

// A request is also how a sleeping service finds out what it missed. Runs
// after the response is on its way, and at most once every few minutes, so
// nobody waits on a stock check to see their screen.
app.use('/api', catchUpOnRequest());

// ─── STEP 5: RATE LIMITING — scoped to /api only ────────────────────────────

/**
 * Two limits, because the two risks are different.
 *
 * The shop sits behind one router, so every till, phone and back-office
 * machine reaches this server from the SAME public address. A single limit
 * keyed on that address is not "200 requests per user" — it is 200 requests
 * for the whole shop, shared. One dashboard tab spends about fifteen a minute
 * on its own, so a normal morning exhausted it and then every request failed,
 * including saving an edit to a product. That is not protection; it is the
 * system refusing to let the business work.
 *
 * So ordinary traffic is counted per signed-in session and set high enough
 * that only a runaway loop reaches it, while sign-in attempts stay counted per
 * address and stay strict — guessing passwords is the thing a limit here is
 * actually for.
 */

// A session's own bucket. The token identifies the device that signed in;
// falling back to the address covers requests made before signing in.
const perSessionKey = (req) => {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    // The token itself is never stored — only a short fingerprint of it, which
    // is enough to tell one session's traffic from another's.
    return 'session:' + crypto.createHash('sha256').update(auth.slice(7)).digest('hex').slice(0, 32);
  }
  return 'ip:' + (req.ip || 'unknown');
};

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: perSessionKey,
  // The key is a session fingerprint, not an address, so the library's
  // IPv6-shape check does not apply to it.
  validate: { ip: false },
  message: {
    success: false,
    message: 'This device has made a great many requests. Please wait a few minutes and try again.',
  },
});

// Brute force is what a limit protects against here, so this one stays tight
// and stays keyed on where the attempts are coming from.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,   // only failed attempts count
  message: {
    success: false,
    message: 'Too many sign-in attempts. Please wait 15 minutes and try again.',
  },
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
app.use('/api', apiLimiter);

// ─── STEP 6: BODY PARSING ─────────────────────────────────────────────────────

// A restore carries the whole database in one request, which can be far
// larger than an ordinary payload. Mounted before the general parser so the
// bigger limit is the one that applies to it.
app.use('/api/backup/restore', express.json({ limit: '200mb' }));
app.use('/api/backup/restore', express.text({ limit: '200mb', type: '*/*' }));

/**
 * Taking a backup carries nothing, so nothing about the body should be able
 * to refuse it.
 *
 * The general parser below is strict: it accepts an object or an array and
 * rejects anything else, so a request whose body was the bare word `null`
 * was answered 400 before it reached the backup code. That is a strange way
 * to lose every backup anybody ever tried to take, and strict parsing buys
 * this route nothing — it reads no body at all.
 */
app.use('/api/backup/create', express.json({ strict: false, limit: '1mb' }));

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// ─── STEP 7: HEALTH + DEBUG ───────────────────────────────────────────────────

app.get('/api/debug', (req, res) => {
  const mongoose = require('mongoose');
  res.json({
    env: {
      NODE_ENV: process.env.NODE_ENV || 'NOT SET',
      JWT_SECRET: process.env.JWT_SECRET ? `SET (${process.env.JWT_SECRET.length} chars)` : 'NOT SET ❌',
      MONGODB_URI: process.env.MONGODB_URI ? 'SET ✓' : 'NOT SET ❌',
      PORT: process.env.PORT || 'NOT SET',
    },
    mongodb: {
      state: mongoose.connection.readyState,
      stateLabel: ['disconnected','connected','connecting','disconnecting'][mongoose.connection.readyState] || 'unknown',
      host: mongoose.connection.host || 'none',
    },
    frontendDist: fs.existsSync(frontendBuild) ? 'EXISTS ✓' : 'MISSING ❌',
  });
});

app.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'ITTEK Solution API is running.',
    data: {
      company: 'DAN & DOR SOLAR COMPANY LIMITED',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
      version: '1.0.0',
    },
  });
});

// ─── STEP 8: API ROUTES ───────────────────────────────────────────────────────

app.use('/api/public', require('./routes/publicReceipt'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/products', require('./routes/products'));
app.use('/api/categories', require('./routes/categories'));
app.use('/api/suppliers', require('./routes/suppliers'));
app.use('/api/pos', require('./routes/pos'));
app.use('/api/expenses', require('./routes/expenses'));
app.use('/api/debts', require('./routes/debts'));
app.use('/api/workers', require('./routes/workers'));
app.use('/api/purchases', require('./routes/purchases'));
app.use('/api/stock-requests', require('./routes/stockRequests'));
app.use('/api/package-plans', require('./routes/packagePlans'));
app.use('/api/director', require('./routes/director'));
app.use('/api/departments', require('./routes/departments'));
app.use('/api/complaints', require('./routes/complaints'));
app.use('/api/my-week', require('./routes/myWeek'));
// A head of department's own sellers: taking them on, and turning them off.
app.use('/api/my-dsrs', require('./routes/myDsrs'));
app.use('/api/dispatches', require('./routes/dispatches'));
app.use('/api/phone-sales', require('./routes/phoneSales'));
app.use('/api/service-charges', require('./routes/serviceCharges'));
app.use('/api/damaged-goods', require('./routes/damagedGoods'));
app.use('/api/cash-up', require('./routes/cashUp'));
app.use('/api/customer-lookup', require('./routes/customerLookup'));
app.use('/api/warranties', require('./routes/warranties'));
app.use('/api/quotations', require('./routes/quotations'));
app.use('/api/reorder', require('./routes/reorder'));
app.use('/api/push', require('./routes/push'));
app.use('/api/receipt-approvals', require('./routes/receiptApprovals'));
app.use('/api/reminders', require('./routes/reminders'));
app.use('/api/contacts', require('./routes/contacts'));
app.use('/api/installations', require('./routes/installations'));
app.use('/api/health', require('./routes/health'));
// The customer-facing board on the shop wall. Read only, and it sends
// only the fields a customer may see — see controllers/signageController.
app.use('/api/signage', require('./routes/signage'));
// The shop's own work, as shown between the prices on that board.
app.use('/api/showcase', require('./routes/showcase'));
app.use('/api/payables', require('./routes/payables'));
app.use('/api/credit-agreements', require('./routes/creditAgreements'));
app.use('/api/financial', require('./routes/financial'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/search', require('./routes/search'));
app.use('/api/backup', require('./routes/backup'));
// Who sold what, to whom, at what discount. Owners only.
app.use('/api/staff-sales', require('./routes/staffSales'));
// Which side of the business the day's money came from. Owners only.
app.use('/api/aspects', require('./routes/aspects'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/audit-logs', require('./routes/auditLogs'));
app.use('/api/sync', require('./routes/sync'));
// The Dan & Dor phone app: field sheets out, agents' sales in.
app.use('/api/field-link', require('./routes/fieldLink'));
app.use('/api/refunds', require('./routes/refunds'));
app.use('/api/loyalty', require('./routes/loyalty'));
app.use('/api/layaways', require('./routes/layaways'));
app.use('/api/fraud', require('./routes/fraud'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/data-admin', require('./routes/dataAdmin'));
app.use('/api/forms', require('./routes/forms'));
app.use('/api/meetings', require('./routes/meetings'));
app.use('/api/targets', require('./routes/targets'));

/**
 * An API path nobody serves is an error, not the app's front page.
 *
 * Without this, the React catch-all below answers every unknown /api call
 * with index.html and a 200. The browser then gets a page of HTML where it
 * expected its data, and the screen quietly shows nothing — no error, no
 * clue. That is how a deployment running behind the frontend looks exactly
 * like a working screen with no records in it.
 */
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    message: `No such endpoint: ${req.method} /api${req.path}. This server may be older than the app.`,
  });
});

// ─── STEP 9: REACT ROUTER CATCH-ALL ──────────────────────────────────────────

if (process.env.NODE_ENV === 'production') {
  app.get('*', (req, res) => {
    const indexPath = path.join(frontendBuild, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      res.status(503).send('Frontend not built. Run: npm --prefix frontend run build');
    }
  });
}

// ─── GLOBAL ERROR HANDLER ─────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err.message);

  if (err.message && err.message.startsWith('CORS:')) {
    return res.status(403).json({ success: false, message: err.message });
  }
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map((e) => e.message);
    return res.status(400).json({ success: false, message: 'Validation error.', errors: messages });
  }
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    return res.status(409).json({ success: false, message: `Duplicate value: ${field} already exists.` });
  }
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ success: false, message: 'Invalid token.' });
  }
  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({ success: false, message: 'Token expired.' });
  }

  const statusCode = err.statusCode || err.status || 500;
  return res.status(statusCode).json({
    success: false,
    message: err.message || 'Internal server error.',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

// ─── DEFAULT SUPER ADMIN CREATION ────────────────────────────────────────────

const ensureSuperAdmin = async () => {
  try {
    const User = require('./models/User');
    const Settings = require('./models/Settings');

    const adminExists = await User.findOne({ role: 'Super Admin' });
    if (!adminExists) {
      await User.create({
        username: 'superadmin',
        email: 'admin@dandorsolar.com',
        password: 'Admin@123',
        role: 'Super Admin',
        is_active: true,
      });
      console.log('Default Super Admin created: admin@dandorsolar.com / Admin@123');
    }

    const LOGO_URL = 'https://scontent.facc6-1.fna.fbcdn.net/v/t39.30808-6/707433689_878908205248703_884185614336842023_n.jpg?_nc_cat=102&ccb=1-7&_nc_sid=833d8c&_nc_eui2=AeFyt1HcPt1R704P4NnOWyRTVPWfzO5VOaRU9Z_M7lU5pBHyLj7sHlqT_1FF_m7deTCdYP_FufRNrCkdW0CTsAoh&_nc_ohc=7dBS36QAdfsQ7kNvwFu9j-1&_nc_oc=AdqjCtPP-ztTxvaX_V4r1H0nWBJkQls-BcAY6x80lAaMNd0tZd-Iwicr4AnCtIHKk1E&_nc_zt=23&_nc_ht=scontent.facc6-1.fna&_nc_gid=7TdPVFdjoPaMmMawmSoTAg&_nc_ss=7b2a8&oh=00_Af5OkTLX9drHXsXFsnfCiVik6RgDxXvLN2ufA5IP83pxMQ&oe=6A1B3F34';
    const COMPANY_DEFAULTS = {
      company_name: 'DAN & DOR SOLAR COMPANY LIMITED',
      company_address: 'Bogoso, Western Region',
      company_phone: '+233 595413632',
      company_email: 'Dananddorsolarcompanyltd@gmail.com',
      currency_symbol: 'GHC',
      logo_url: LOGO_URL,
    };
    const settingsExists = await Settings.findOne();
    if (!settingsExists) {
      await Settings.create(COMPANY_DEFAULTS);
    } else {
      // Seed ONLY the fields that are still empty. This used to $set every
      // default on every boot, which silently reverted anything an admin saved
      // — a new logo would disappear the next time the service restarted, and
      // on Render's free tier that happens whenever it idles down.
      const missing = {};
      for (const [key, value] of Object.entries(COMPANY_DEFAULTS)) {
        const current = settingsExists[key];
        if (current === undefined || current === null || String(current).trim() === '') {
          missing[key] = value;
        }
      }
      if (Object.keys(missing).length > 0) {
        await Settings.updateOne({ _id: settingsExists._id }, { $set: missing });
        console.log(`Seeded missing company settings: ${Object.keys(missing).join(', ')}`);
      }

      // One-time correction of the old seeded phone number.
      //
      // The Settings form was sending camelCase keys to an API that reads
      // snake_case, so nothing an admin typed was ever saved and this value
      // could only have come from the old seeder. Matching on that exact
      // string means a number the shop actually chose is never touched.
      const STALE_SEEDED_PHONE = '+233 598565277';
      if (String(settingsExists.company_phone || '').trim() === STALE_SEEDED_PHONE) {
        await Settings.updateOne(
          { _id: settingsExists._id },
          { $set: { company_phone: COMPANY_DEFAULTS.company_phone } }
        );
        console.log(`Corrected seeded company phone to ${COMPANY_DEFAULTS.company_phone}`);
      }
    }
    // Email is optional, and an older deployment may still carry an index that
    // does not say so — which rejects the second user created without one.
    try {
      const result = await User.ensureEmailIndex();
      if (result.changed) {
        console.log(`Rebuilt the users email index${result.replaced ? ` (replaced ${result.replaced})` : ''}`);
      }
    } catch (indexErr) {
      console.error('Could not rebuild the users email index:', indexErr.message);
    }
  } catch (error) {
    console.error('Super admin init error:', error.message);
  }
};

// ─── SERVER START ─────────────────────────────────────────────────────────────

const startServer = async () => {
  /**
   * One HTTP server for both the API and the meeting signalling.
   *
   * app.listen() creates a server and hides it, and the WebSocket
   * upgrade has to be attached to that same object — a meeting socket
   * arrives as an ordinary HTTP request asking to be upgraded, on the
   * same port as everything else. Creating it here makes it reachable.
   */
  const http = require('http');
  const server = http.createServer(app);

  try {
    require('./utils/meetingSignals').attach(server);
  } catch (err) {
    // A shop with no meetings in progress should still get its till.
    console.error('Meeting signalling unavailable:', err.message);
  }

  server.listen(PORT, () => {
    console.log(`\n========================================`);
    console.log(`  ITTEK Solution — DAN & DOR SOLAR`);
    console.log(`  Port: ${PORT} | Env: ${process.env.NODE_ENV || 'development'}`);
    console.log(`========================================\n`);
  });

  try {
    await connectDB();
    await ensureSuperAdmin();
    startSchedulers();
    require('./utils/fieldLink').startFieldLink();
  } catch (error) {
    console.error('Startup error:', error.message);
  }
};

process.on('unhandledRejection', (reason) => console.error('Unhandled Rejection:', reason));
process.on('uncaughtException', (error) => { console.error('Uncaught Exception:', error); process.exit(1); });
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

// Only start the HTTP server when run directly (node server.js / Render).
// Vercel imports this file as a module — it handles the port itself.
if (require.main === module) {
  startServer();
} else {
  // Serverless (Vercel): connect DB on cold start, no app.listen().
  // ensureSuperAdmin() also has to run here — without it a Vercel-only
  // deployment never gets its default admin or Settings document, and every
  // login fails with "Invalid credentials".
  connectDB()
    .then(() => ensureSuperAdmin())
    .catch((err) => console.error('Serverless startup error:', err.message));
}

module.exports = app;
