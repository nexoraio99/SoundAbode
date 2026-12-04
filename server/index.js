import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import dns from 'dns';
import { randomBytes, createHmac, timingSafeEqual } from 'crypto';
import nodemailer from 'nodemailer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// ─── Meta Conversions API — graceful optional load ───────────────────────────
// All CAPI logic is isolated in metaCapi.js. If this module fails to load,
// the server starts normally and CAPI is silently disabled.
let sendCapiEventForStatus = async () => {};
let sendTestCapiEvent = async () => ({ success: false, error: 'CAPI module not loaded' });
try {
  const capiModule = await import('./metaCapi.js');
  sendCapiEventForStatus = capiModule.sendCapiEventForStatus;
  sendTestCapiEvent = capiModule.sendTestCapiEvent;
  console.log('[CAPI] Meta Conversions API module loaded successfully.');
} catch (capiLoadErr) {
  console.warn('[CAPI] metaCapi.js could not be loaded — CAPI disabled. Error:', capiLoadErr.message);
}

// ─── Meta Lead Ads Webhook — graceful optional load ─────────────────────────
let handleWebhookVerification = (req, res) => res.status(501).send('Webhook not loaded');
let handleWebhookEvent = async (_req, res) => res.status(501).send('Webhook not loaded');
let persistMetaLead = async () => null;
let subscribePageToLeadWebhook = async () => null;
let fetchLeadFromMeta = async () => null;
let parseLeadFieldData = () => ({ name: '', email: '', phone: '', courseInterest: '', additionalNotes: '' });
try {
  const leadWebhookModule = await import('./metaLeadWebhook.js');
  handleWebhookVerification = leadWebhookModule.handleWebhookVerification;
  handleWebhookEvent = leadWebhookModule.handleWebhookEvent;
  persistMetaLead = leadWebhookModule.persistMetaLead;
  subscribePageToLeadWebhook = leadWebhookModule.subscribePageToLeadWebhook;
  fetchLeadFromMeta = leadWebhookModule.fetchLeadFromMeta;
  parseLeadFieldData = leadWebhookModule.parseLeadFieldData;
  // Pull-based lead retrieval (fetches all leads from page's forms via Graph API)
  if (leadWebhookModule.fetchAllLeadsFromPage) {
    globalThis._fetchAllLeadsFromPage = leadWebhookModule.fetchAllLeadsFromPage;
  }
  if (leadWebhookModule.resolvePageAccessToken) {
    globalThis._resolvePageAccessToken = leadWebhookModule.resolvePageAccessToken;
  }
  console.log('[Meta Webhook] Meta Lead Ads Webhook module loaded successfully.');

  // Automatically ensure the Facebook Page is subscribed to this app's leadgen webhook
  if (process.env.META_PAGE_ACCESS_TOKEN) {
    setTimeout(() => {
      subscribePageToLeadWebhook('1609738365919238').catch((err) => {
        console.warn('[Meta Webhook] Auto-subscribe notice:', err.message);
      });
    }, 1500);
  }
} catch (webhookLoadErr) {
  console.warn('[Meta Webhook] metaLeadWebhook.js could not be loaded. Error:', webhookLoadErr.message);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKUPS_DIR = path.join(__dirname, 'backups');

if (!fs.existsSync(BACKUPS_DIR)) {
  try {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  } catch (err) {
    console.warn('[BACKUP] Could not create backups directory:', err.message);
  }
}

// Graceful optional dependency loading — server starts even if not yet installed.
// Run `npm install` in /server to activate full security.
let helmet;
let rateLimit;
try {
  helmet = (await import('helmet')).default;
} catch {
  console.warn('[WARN] helmet not installed — HTTP security headers disabled. Run: npm install');
  helmet = null;
}
try {
  const mod = await import('express-rate-limit');
  rateLimit = mod.rateLimit;
} catch {
  console.warn('[WARN] express-rate-limit not installed — login rate limiting disabled. Run: npm install');
  rateLimit = null;
}

dotenv.config();

// Configure high-performance DNS resolution
try {
  if (dns.setDefaultResultOrder) {
    dns.setDefaultResultOrder('ipv4first');
  }
} catch {
  // Fallback to system default DNS
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
let PORT = parseInt(process.env.PORT || '3001', 10);

// ─── Require MONGODB_URI from environment — never hard-code credentials ────────
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error('[FATAL] MONGODB_URI environment variable is not set. Set it in server/.env and restart.');
  process.exit(1);
}

// ─── Security Middleware ───────────────────────────────────────────────────────

// Helmet sets essential HTTP security headers (CSP, X-Frame-Options, HSTS, etc.)
if (helmet) {
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://images.unsplash.com',
            'https://images.pexels.com',
            'https://soundabode.com',
            'https://www.soundabode.com',
          ],
          connectSrc: ["'self'", 'https://script.google.com', 'https://*.mongodb.net', 'https://*.onrender.com', 'https://raw.githubusercontent.com', 'https://*.githubusercontent.com'],
          mediaSrc: ["'self'", 'data:', 'blob:', 'https:', 'https://raw.githubusercontent.com', 'https://*.githubusercontent.com'],
          frameSrc: ["'none'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin' },
      frameguard: { action: 'deny' },
      hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
      },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      noSniff: true,
      xssFilter: true,
    })
  );
} else {
  console.warn('[WARN] Skipping helmet — install it for production use.');
}

// Custom HTTP Security Headers Middleware — enforces essential security headers on all responses
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('X-Download-Options', 'noopen');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  next();
});

// CORS — restrict to configured origin(s) only
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN || 'https://soundabode.com,https://www.soundabode.com,http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (server-to-server, health checks, curl)
      if (!origin) return callback(null, true);

      // Exact-match the configured list, plus the Cloudflare Pages previews for this
      // project and local dev hosts. Substring checks (e.g. includes('soundabode.com'))
      // would also match attacker domains like soundabode.com.evil.net.
      let hostname = '';
      try {
        hostname = new URL(origin).hostname;
      } catch {
        return callback(null, false);
      }
      const isAllowed =
        ALLOWED_ORIGINS.includes(origin) ||
        hostname === 'soundabode.pages.dev' ||
        hostname.endsWith('.soundabode.pages.dev') ||
        (process.env.NODE_ENV !== 'production' && (hostname === 'localhost' || hostname === '127.0.0.1'));

      if (isAllowed) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
  })
);

// Body size limit — allows photo uploads (compressed passport photos ~50-200KB, max limit 15MB)
// Preserves req.rawBody for cryptographic webhook signature verification (Meta Webhook HMAC SHA-256)
app.use(
  express.json({
    limit: '15mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ limit: '15mb', extended: true }));

// Strip MongoDB operator keys ($gt, $ne, $where…) and dotted paths from client input
// so request data can never be interpreted as a query/update operator.
function stripMongoOperators(value) {
  if (Array.isArray(value)) return value.map(stripMongoOperators);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor') {
        delete value[key];
      } else {
        value[key] = stripMongoOperators(value[key]);
      }
    }
  }
  return value;
}
app.use((req, _res, next) => {
  if (req.body) stripMongoOperators(req.body);
  if (req.params) stripMongoOperators(req.params);
  if (req.query) stripMongoOperators(req.query);
  next();
});

// Rate limit for public, unauthenticated form submissions (contact / admission)
const publicFormLimiter = rateLimit
  ? rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many submissions. Please try again later.' },
    })
  : (_req, _res, next) => next();

// Anti-caching headers on all API routes to ensure real-time fresh data
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  next();
});

// ─── Real-Time Server-Sent Events (SSE) Live Stream ───────────────────────────
// Connected streams and who is on each, so every event only reaches users allowed to see it
const sseClients = new Map();

// A teacher owns an attendance record they marked: exact email, or (older records) exact name.
// Exact matches only; a substring match let "Ashu" see records marked by "Ashutosh".
function isAttendanceOwner(record, user) {
  if (!record || !user) return false;
  const by = String(record.markedBy || '').trim().toLowerCase();
  const byName = String(record.markedByName || '').trim().toLowerCase();
  const email = String(user.email || '').trim().toLowerCase();
  const name = String(user.name || '').trim().toLowerCase();
  return (email && by === email) || (name && (by === name || byName === name));
}

// Admins receive every event. Teachers only receive what their own API access already shows
// them: their attendance, the student roster, and leads assigned to them. Admissions (Aadhaar,
// address, photo), fee receipts and unassigned leads stay admin-only.
function canReceiveLiveEvent(user, type, data) {
  if (user.role === 'admin') return true;
  switch (type) {
    case 'ATTENDANCE_SAVED':
      return isAttendanceOwner(data, user);
    case 'ATTENDANCE_DELETED':
    case 'ATTENDANCE_PURGED':
    case 'STUDENT_SAVED':
    case 'STUDENT_DELETED':
      return true;
    case 'INQUIRY_SAVED':
      return String(data?.assignedTo || '').toLowerCase() === String(user.email || '').toLowerCase();
    default:
      return false;
  }
}

function broadcastLiveEvent(type, data) {
  const message = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [client, user] of sseClients) {
    if (!canReceiveLiveEvent(user, type, data)) continue;
    try {
      client.write(message);
    } catch {
      sseClients.delete(client);
    }
  }
}

// Live SSE endpoint for CMS Admin real-time updates (Authenticated only)
app.get('/api/live-stream', (req, res) => {
  let token = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (req.query && req.query.token) {
    token = String(req.query.token).trim();
  }

  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized: Valid CMS session token required for live stream.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable proxy buffering (Nginx/Render)
  res.flushHeaders?.();

  // Send initial ping to confirm connection
  res.write(`event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);

  sseClients.set(res, user);

  // Keep-alive heartbeat every 20s
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Rate limit on the auth endpoint — max 20 attempts per IP per 15 minutes
const authLimiter = rateLimit
  ? rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 20,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many login attempts. Please try again after a moment.' },
    })
  : (_req, _res, next) => next(); // no-op fallback

const PRESET_USERS = {
  'abhinav@soundabode.com': { name: 'Abhinav', role: 'admin', passEnv: 'ADMIN_PASSCODE' },
  'admin@soundabode.com': { name: 'Soundabode Admin', role: 'admin', passEnv: 'ADMIN_PASSCODE' },
  'services@soundabode.com': { name: 'Soundabode Services', role: 'admin', passEnv: 'ADMIN_PASSCODE' },
  'soundabode@soundabode.com': { name: 'Soundabode', role: 'admin', passEnv: 'ADMIN_PASSCODE' },
  'devangdhakate22@gmail.com': { name: 'Developer Admin', role: 'admin', passEnv: 'ADMIN_PASSCODE' },
  'ashu@soundabode.com': { name: 'Ashu', role: 'teacher', passEnv: 'ASHU_PASSCODE' },
  'vaibhav@soundabode.com': { name: 'Vaibhav', role: 'teacher', passEnv: 'VAIBHAV_PASSCODE' },
  'vrishan@soundabode.com': { name: 'Vrishan', role: 'teacher', passEnv: 'VRISHAN_PASSCODE' },
};

// ─── Cryptographic Session & Token Management ───────────────────────────────────
// Tokens are HMAC-signed and expire; there is no hard-coded fallback secret.
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET || process.env.ADMIN_PASSCODE;
if (!SESSION_SECRET) {
  console.error('[FATAL] SESSION_SECRET (or ADMIN_PASSCODE) must be set in server/.env.');
  process.exit(1);
}
if (!process.env.SESSION_SECRET) {
  console.warn('[WARN] SESSION_SECRET is not set — falling back to ADMIN_PASSCODE for token signing. Set a long random SESSION_SECRET.');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function signPayload(payload) {
  return createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
}

function createSession(user) {
  const payload = Buffer.from(
    JSON.stringify({
      email: user.email,
      name: user.name,
      role: user.role,
      t: Date.now(),
    })
  ).toString('base64url');
  return `${payload}.${signPayload(payload)}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return null;
  if (!safeEqual(sig, signPayload(payload))) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || typeof data.t !== 'number' || Date.now() - data.t > SESSION_TTL_MS) return null;
    // Role and name always come from the server-side user table, not the token
    const preset = PRESET_USERS[String(data.email || '').toLowerCase()];
    if (!preset) return null;
    return { email: data.email, name: preset.name, role: preset.role };
  } catch {
    return null;
  }
}

// Auth middleware — validates Bearer token on protected routes
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }
  req.sessionUser = user;
  next();
}

// Admin-only middleware
function requireAdmin(req, res, next) {
  if (!req.sessionUser || req.sessionUser.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden. Admin access required.' });
  }
  next();
}

// ─── MongoDB Connection ────────────────────────────────────────────────────────
let isConnected = false;

// Public resolvers used when the local network's DNS cannot answer SRV lookups
// (common with ISP / home-router DNS: "querySrv EBADRESP / ECONNREFUSED / ETIMEOUT").
const PUBLIC_DNS_SERVERS = ['1.1.1.1', '8.8.8.8', '1.0.0.1', '8.8.4.4'];
const DB_RETRY_MS = 30000;
let usingPublicDns = false;

function isDnsError(err) {
  const msg = String(err?.message || '');
  return /querySrv|queryTxt|ENOTFOUND|EBADRESP|ECONNREFUSED|ETIMEOUT|ESERVFAIL/i.test(msg);
}

async function connectDB() {
  const options = {
    dbName: 'soundabode',
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 10000,
    maxPoolSize: 10,
    minPoolSize: 2,
    socketTimeoutMS: 45000,
    family: 4,
  };

  const maskedUri = MONGODB_URI.replace(/:([^@]+)@/, (_, pwd) => `:${'*'.repeat(pwd.length)}@`);
  console.log('[INFO] Connecting to MongoDB:', maskedUri);

  try {
    await mongoose.connect(MONGODB_URI, options);
  } catch (err) {
    if (!usingPublicDns && isDnsError(err)) {
      console.warn(`[WARN] MongoDB DNS lookup failed (${err.message}). Retrying with public DNS resolvers.`);
      dns.setServers(PUBLIC_DNS_SERVERS);
      usingPublicDns = true;
      return connectDB();
    }
    console.error('[ERROR] MongoDB connect failed:', err.name, '-', err.message);
    console.warn(`[WARN] MongoDB unavailable — data endpoints will return empty results. Retrying in ${DB_RETRY_MS / 1000}s.`);
    setTimeout(connectDB, DB_RETRY_MS);
    return;
  }

  isConnected = true;
  console.log('[SUCCESS] Connected to MongoDB Atlas successfully.');
  try {
    await autoSeedIfEmpty();
  } catch (seedErr) {
    console.error('[ERROR] Startup data maintenance failed:', seedErr.message);
  }
}

mongoose.connection.on('disconnected', () => { isConnected = false; });
mongoose.connection.on('reconnected', () => { isConnected = true; });

connectDB();

// ─── ATTRIBUTION & SOURCE RESOLUTION ──────────────────────────────────────────
function resolveLeadSource(attribution) {
  if (!attribution || typeof attribution !== 'object') {
    return 'Direct';
  }

  const fbclid = String(attribution.fbclid || '').trim();
  const gclid = String(attribution.gclid || '').trim();
  const utm_source = String(attribution.utm_source || '').trim();
  const utm_medium = String(attribution.utm_medium || '').trim();
  const referrer = String(attribution.referrer || '').trim();

  const utmSourceLower = utm_source.toLowerCase();
  const utmMediumLower = utm_medium.toLowerCase();

  // 1. fbclid present OR utm_source is "facebook"/"instagram"/"meta" -> "Meta Ads"
  if (fbclid || utmSourceLower === 'facebook' || utmSourceLower === 'instagram' || utmSourceLower === 'meta') {
    return 'Meta Ads';
  }

  // 2. gclid present OR (utm_source is "google" AND utm_medium is "cpc"/"ppc"/"paid") -> "Google Ads"
  if (
    gclid ||
    (utmSourceLower === 'google' &&
      (utmMediumLower === 'cpc' || utmMediumLower === 'ppc' || utmMediumLower === 'adwords' || utmMediumLower === 'paid'))
  ) {
    return 'Google Ads';
  }

  // 3. utm_source present (anything else) -> "Campaign: {utm_source}"
  if (utm_source) {
    return `Campaign: ${utm_source}`;
  }

  // 4. referrer exists and is NOT our own domain -> "Organic/Referral"
  if (referrer) {
    try {
      const refUrl = new URL(referrer.startsWith('http') ? referrer : `https://${referrer}`);
      const isOwnDomain =
        refUrl.hostname.endsWith('soundabode.com') ||
        refUrl.hostname === 'soundabode.com' ||
        refUrl.hostname === 'localhost' ||
        refUrl.hostname === '127.0.0.1';

      if (!isOwnDomain) {
        return 'Organic/Referral';
      }
    } catch {
      if (!referrer.includes('soundabode.com') && !referrer.startsWith('/')) {
        return 'Organic/Referral';
      }
    }
  }

  // 5. no referrer, no utm, no click id -> "Direct"
  return 'Direct';
}

// ─── SCHEMAS & MODELS ──────────────────────────────────────────────────────────
const attributionSchema = new mongoose.Schema(
  {
    source: { type: String, default: 'Direct' },
    utm_source: { type: String, default: '' },
    utm_medium: { type: String, default: '' },
    utm_campaign: { type: String, default: '' },
    utm_content: { type: String, default: '' },
    utm_term: { type: String, default: '' },
    fbclid: { type: String, default: '' },
    gclid: { type: String, default: '' },
    referrer: { type: String, default: '' },
    landing_page: { type: String, default: '' },
    // Meta CAPI match quality fields (captured from browser at form submission)
    fbp: { type: String, default: '' },
    fbc: { type: String, default: '' },
    user_agent: { type: String, default: '' },
    event_source_url: { type: String, default: '' },
  },
  { _id: false }
);

const inquirySchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  email: { type: String, default: '' },
  phone: { type: String, default: '' },
  courseInterest: { type: String, default: 'General Inquiry' },
  message: { type: String, default: '' },
  source: { type: String, default: 'Contact Form' },
  attribution: { type: attributionSchema, default: () => ({ source: 'Direct' }) },
  submittedAt: { type: Date, default: Date.now },
  status: { type: String, enum: ['NEW', 'CONTACTED', 'ENROLLED', 'ARCHIVED'], default: 'NEW' },
  notes: { type: String, default: '' },
  // Optional: Meta Lead Ad ID (15–17 digit ID from Meta Lead Ads webhook)
  metaLeadId: { type: String, default: '' },
  // Lead ownership — set by an admin; teachers only see leads assigned to them
  assignedTo: { type: String, default: '', index: true },
  assignedToName: { type: String, default: '' },
  assignedBy: { type: String, default: '' },
  assignedAt: { type: Date, default: null },
  // Why a lead was archived (required when status is ARCHIVED)
  archiveReason: { type: String, default: '' },
  archiveNote: { type: String, default: '' },
  statusUpdatedBy: { type: String, default: '' },
  statusUpdatedAt: { type: Date, default: null },
  // Call notes from whoever contacted the lead (newest last). Separate from `notes`,
  // which Meta sync overwrites.
  comments: {
    type: [
      {
        _id: false,
        id: { type: String, required: true },
        text: { type: String, required: true },
        authorEmail: { type: String, default: '' },
        authorName: { type: String, default: '' },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    default: [],
  },
});

const LEAD_STATUSES = ['NEW', 'CONTACTED', 'ENROLLED', 'ARCHIVED'];
const ARCHIVE_REASONS = [
  'Did not respond',
  'Did not enquire',
  'Not interested',
  'Fees / budget too high',
  'Joined another academy',
  'Timing / location issue',
  'Invalid contact details',
  'Duplicate lead',
  'Other',
];

const blogPostSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  slug: { type: String, required: true },
  excerpt: { type: String, default: '' },
  content: { type: String, default: '' },
  category: { type: String, default: 'PRODUCTION' },
  coverImage: { type: String, default: '' },
  readTimeMinutes: { type: Number, default: 5 },
  authorName: { type: String, default: 'Soundabode Team' },
  authorRole: { type: String, default: 'Academy Mentor' },
  authorAvatarUrl: { type: String, default: '' },
  isFeatured: { type: Boolean, default: false },
  tags: [{ type: String }],
  publishedAt: { type: String, default: () => new Date().toISOString() },
  // SEO fields set in the CMS editor. No defaults: a post saved without them keeps
  // them unset, so the site falls back to the built-in post's values.
  updatedAt: { type: String },
  metaTitle: { type: String },
  metaDescription: { type: String },
  focusKeyword: { type: String },
  canonicalUrl: { type: String },
  ogTitle: { type: String },
  ogDescription: { type: String },
  ogImage: { type: String },
  twitterCard: { type: String },
  noIndex: { type: Boolean },
  schemaType: { type: String },
});

const studentSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  email: { type: String, default: '' },
  phone: { type: String, default: '' },
  course: { type: String, default: '' },
  courses: [{ type: String }],
  batch: { type: String, default: '' },
  batches: [{ type: String }],
  enrolledDate: { type: String, default: () => new Date().toISOString().split('T')[0] },
  // A completed course leaves `courses` and is recorded here. Each completion waits for an
  // admin decision: upgrade to a next course, or close it as not upgrading.
  courseCompletions: {
    type: [
      {
        _id: false,
        id: { type: String, required: true },
        course: { type: String, required: true },
        batch: { type: String, default: '' },
        completedOn: { type: String, required: true }, // YYYY-MM-DD
        completedBy: { type: String, default: '' },
        note: { type: String, default: '' },
        upgradeStatus: { type: String, enum: ['PENDING', 'UPGRADED', 'NOT_UPGRADING'], default: 'PENDING' },
        upgradedTo: { type: String, default: '' },
        admissionId: { type: String, default: '' },
        admissionFormNo: { type: String, default: '' },
        closeReason: { type: String, default: '' },
        decidedBy: { type: String, default: '' },
        decidedAt: { type: Date, default: null },
      },
    ],
    default: [],
  },
  attendanceRecords: [
    {
      date: String,
      status: { type: String, enum: ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED'] },
      notes: String,
    },
  ],
});

const admissionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  formNo: { type: String, required: true },
  formType: { type: String, enum: ['DJ', 'EMP'], default: 'DJ' },
  firstName: { type: String, required: true },
  lastName: { type: String, default: '' },
  cellPhone: { type: String, default: '' },
  workPhone: { type: String, default: '' },
  email: { type: String, default: '' },
  aadharNo: { type: String, default: '' },
  fatherName: { type: String, default: '' },
  address: { type: String, default: '' },
  courseOpted: { type: String, default: '' },
  tenure: { type: String, default: '' },
  fee: { type: String, default: '' },
  paymentOption: { type: String, enum: ['Full Payment', '2 Easy Instalments', ''], default: '' },
  agreedToTerms: { type: Boolean, default: true },
  signatureName: { type: String, default: '' },
  photoUrl: { type: String, default: '' },
  submittedAt: { type: String, default: () => new Date().toISOString() },
  status: { type: String, enum: ['NEW', 'CONTACTED', 'ENROLLED', 'ARCHIVED'], default: 'NEW' },
  // 'UPGRADE' = created by the CMS when an admin upgraded an enrolled student to a new course
  origin: { type: String, enum: ['FORM', 'UPGRADE'], default: 'FORM' },
  studentId: { type: String, default: '' },
  upgradedFrom: { type: String, default: '' },
});

const attendanceRecordSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  studentId: { type: String, required: true },
  studentName: { type: String, default: '' },
  studentEmail: { type: String, default: '' },
  studentPhone: { type: String, default: '' },
  course: { type: String, default: '' },
  batch: { type: String, default: '' },
  date: { type: String, required: true },
  timeSlot: { type: String, default: '11:00 AM - 01:00 PM' },
  status: { type: String, enum: ['PRESENT', 'ABSENT', 'PRACTICE_SESSION', 'GROUP_SESSION', 'NA'], default: 'PRESENT' },
  comment: { type: String, default: '' },
  markedBy: { type: String, required: true },
  markedByName: { type: String, default: 'Staff' },
  markedByRole: { type: String, enum: ['admin', 'teacher'], default: 'teacher' },
  updatedAt: { type: String, default: () => new Date().toISOString() },
});

const feeReceiptSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  receiptNo: { type: String, required: true },
  studentName: { type: String, required: true },
  courseName: { type: String, default: '' },
  amount: { type: Number, required: true, min: 0 },
  paymentMode: { type: String, default: 'Cash' },
  periodFrom: { type: String, default: '' },
  periodTo: { type: String, default: '' },
  date: { type: String, required: true },
  comment: { type: String, default: '' },
}, { timestamps: true });

const issueSchema = new mongoose.Schema({
  id: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  category: { type: String, default: 'Bug / Technical Issue' },
  priority: { type: String, default: 'Medium' },
  reporterEmail: { type: String, default: '' },
  reporterName: { type: String, default: '' },
  reporterRole: { type: String, default: '' },
  systemInfo: { type: mongoose.Schema.Types.Mixed, default: {} },
  status: { type: String, enum: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'], default: 'OPEN' },
  developerNotes: { type: String, default: '' },
  createdAt: { type: String, default: () => new Date().toISOString() },
  updatedAt: { type: String, default: () => new Date().toISOString() }
});

const InquiryModel = mongoose.model('Inquiry', inquirySchema);
const BlogPostModel = mongoose.model('BlogPost', blogPostSchema);
const StudentModel = mongoose.model('Student', studentSchema);
const AdmissionModel = mongoose.model('Admission', admissionSchema);
const AttendanceRecordModel = mongoose.model('AttendanceRecord', attendanceRecordSchema);
const FeeReceiptModel = mongoose.model('FeeReceipt', feeReceiptSchema);
const IssueModel = mongoose.model('Issue', issueSchema);

const INITIAL_STUDENT_SEED = [
  {
    id: 'std-001',
    name: 'Shailendra Chakravarthy',
    email: 'shailendrachakravarthy8@gmail.com',
    phone: '9866514403/9307031006',
    course: 'Complete DJ training course',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-01',
  },
  {
    id: 'std-002',
    name: 'Deeksha Vishwakarma',
    email: 'deekshavishwakarma705@gmail.com',
    phone: '8319948935/8819007910',
    course: 'Complete DJ training course',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-01',
  },
  {
    id: 'std-003',
    name: 'Sonal Shandilya',
    email: 'Sha.sonal@gmail.com',
    phone: '9798880002',
    course: 'Basic DJ training course',
    batch: 'Weekend Batch',
    enrolledDate: '2026-08-02',
  },
  {
    id: 'std-004',
    name: 'Ridhima Deshpande',
    email: 'ridhimadeshpande990@gmail.com',
    phone: '9527556666',
    course: 'Special 3 months rekordbox course - 50,000',
    batch: 'Special Batch',
    enrolledDate: '2026-08-03',
  },
  {
    id: 'std-005',
    name: 'Pranavadeep Bagul',
    email: 'pranavdeeponly@gmail.com',
    phone: '9322060312',
    course: 'Beginner electronic music production',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-04',
  },
  {
    id: 'std-006',
    name: 'Chaitanya Jain',
    email: 'djchaitanyajain100@gmail.com',
    phone: '9172902597',
    course: 'Beginner electronic music production',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-06',
  },
  {
    id: 'std-007',
    name: 'Kush Kachoriya',
    email: 'Kk.wav.work@gmail.com',
    phone: '7046029474',
    course: 'Beginner electronic music production',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-07',
  },
  {
    id: 'std-008',
    name: 'Yogesh Kashid',
    email: 'kashidyogesh096@gmail.com',
    phone: '7875547537',
    course: 'Basic DJ training course plus DJ training crash course',
    batch: 'Crash Course Batch',
    enrolledDate: '2026-08-08',
  },
  {
    id: 'std-009',
    name: 'Rohit Govvilkar',
    email: 'rohietgovvilkar@gmail.com',
    phone: '8767607223',
    course: 'Basic training course',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-09',
  },
  {
    id: 'std-010',
    name: 'Devansh Prasad',
    email: 'regurgmusic@gmail.com',
    phone: '9381340066',
    course: 'Basic DJ training course',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-10',
  },
  {
    id: 'std-011',
    name: 'Tavjot Singh',
    email: 'tavjyotsingh76782222@gmail.com',
    phone: '7678115930',
    course: 'Complete DJ training course',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-11',
  },
  {
    id: 'std-012',
    name: 'Sharvil Sonawane',
    email: '',
    phone: '9158979991/9049499991',
    course: 'Beginner electronic music production',
    batch: 'Regular Batch',
    enrolledDate: '2026-08-12',
  },
  {
    id: 'std-013',
    name: 'Guruprasad Dabhekar',
    email: 'dabhekarguruprasad894@gmail.com',
    phone: '8857092595 / 9921228622',
    course: 'Basic DJ Course',
    batch: 'Regular Studio Batch (Mon/Wed/Fri)',
    enrolledDate: '2026-07-28',
  },
  {
    id: 'std-014',
    name: 'Bela Lomash',
    email: 'blomash@gmail.com',
    phone: '+1 (562) 981-4693',
    course: 'Basic DJ Course',
    batch: 'Regular Studio Batch (Mon/Wed/Fri)',
    enrolledDate: '2026-08-01',
  },
  {
    id: 'std-015',
    name: 'Gurbani Singh',
    email: 'gurbanisingh040208@gmail.com',
    phone: '7009385250',
    course: 'Basic DJ Course',
    batch: 'Regular Studio Batch (Mon/Wed/Fri)',
    enrolledDate: '2026-08-09',
  },
  {
    id: 'std-016',
    name: 'Priyanka Bramhane',
    email: 'priyankaingle01@gmail.com',
    phone: '8446383170',
    course: 'Complete DJ Training Course (Level 01 + Level 02)',
    batch: 'Regular DJ Studio Batch',
    enrolledDate: '2026-08-22',
  },
  {
    id: 'std-017',
    name: 'Devesh Walke',
    email: 'deveshwalke83@gmail.com',
    phone: '9607792149',
    course: 'Beginner Electronic Music Production',
    batch: 'Regular EMP Studio Batch',
    enrolledDate: '2026-08-24',
  },
  {
    id: 'std-018',
    name: 'Melrick Mascarenhas',
    email: 'melrickmascarenhas447@gmail.com',
    phone: '7795903902',
    course: 'Beginner Electronic Music Production',
    batch: 'Regular EMP Studio Batch',
    enrolledDate: '2026-08-31',
  },
  {
    id: 'std-019',
    name: 'Rahul Saha',
    email: 'saharahul891@gmail.com',
    phone: '8999107403',
    course: 'Complete DJ Training Course (Level 01 + Level 02)',
    batch: 'Regular DJ Studio Batch',
    enrolledDate: '2026-09-04',
  },
];

async function syncAndMigrateStudentSequence() {
  try {
    if (mongoose.connection.readyState !== 1) return;
    console.log('[MIGRATION] Checking and standardizing student IDs sequence...');

    const migrationMap = {
      // Legacy ObjectIds
      '6a80bc1c6a8952fb6f77991e': 'std-001',
      '6a80bc1c6a8952fb6f77991f': 'std-002',
      '6a80bc1c6a8952fb6f779920': 'std-003',
      '6a80bc1c6a8952fb6f779921': 'std-004',
      '6a80bc1c6a8952fb6f779922': 'std-005',
      '6a80bc1c6a8952fb6f779924': 'std-006',
      '6a80bc1c6a8952fb6f779925': 'std-007',
      '6a80bc1c6a8952fb6f779926': 'std-008',
      '6a80bc1c6a8952fb6f779927': 'std-009',
      '6a80bc1c6a8952fb6f779928': 'std-010',
      '6a80bc1c6a8952fb6f779929': 'std-011',
      '6a80bc1c6a8952fb6f77992a': 'std-012',
      '6a82f66ac9c1d901c179c0ec': 'std-013',
      '6a875146c9c1d901c17a3abc': 'std-014',
      '6a81b980c9c1d901c1788bfb': 'std-015',
      '6a85b66bc9c1d901c17a2b2d': 'std-016',
      '6a8c4aabc9c1d901c17bffc6': 'std-017',
      '6a95898ec1a9dab435071ed9': 'std-018',
      '6a9a8b8cc1a9dab4350c0472': 'std-019',
    };

    // 1. Create any of the 19 original students that are missing. Existing records are
    //    never overwritten: admins edit courses, batches and contact details in the CMS,
    //    and re-applying the seed on every restart used to revert those edits.
    for (const cStd of INITIAL_STUDENT_SEED) {
      // Prefer the exact id; fall back to email, then name, only to recognise a legacy record
      const existing =
        (await StudentModel.findOne({ id: cStd.id })) ||
        (cStd.email ? await StudentModel.findOne({ email: new RegExp('^' + escapeRegex(cStd.email.trim()) + '$', 'i') }) : null) ||
        (await StudentModel.findOne({ name: new RegExp('^' + escapeRegex(cStd.name.trim()) + '$', 'i') }));

      if (existing) {
        // Only legacy ObjectId-style ids are migrated; a std-NNN id is a real, separate student
        const oldId = existing.id;
        if (oldId && oldId !== cStd.id && !/^std-\d+$/i.test(oldId)) {
          migrationMap[oldId] = cStd.id;
        }
      } else {
        await StudentModel.create(cStd);
      }
    }

    // (Removed: deleting students that share a name with a seed student. Two real
    //  students can share a name, and the delete also moved their attendance.)

    // 3. Migrate all AttendanceRecord documents to reference the clean sequential IDs
    for (const [oldId, newId] of Object.entries(migrationMap)) {
      if (oldId !== newId) {
        const res = await AttendanceRecordModel.updateMany(
          { studentId: oldId },
          { $set: { studentId: newId } }
        );
        if (res.modifiedCount > 0) {
          console.log(`[MIGRATION] Migrated ${res.modifiedCount} attendance records from ${oldId} -> ${newId}`);
        }
      }
    }

    // (Removed: re-pointing attendance to seed students by name match, for the same reason.)

    // 5. Ensure any additional enrolled students (beyond seed 1..19) follow the clean sequence std-020, std-021...
    const nonSeedStudents = await StudentModel.find({
      id: { $nin: INITIAL_STUDENT_SEED.map((s) => s.id) },
    }).sort({ createdAt: 1, _id: 1 });

    let currentSeq = 19;
    for (const s of nonSeedStudents) {
      const match = String(s.id || '').match(/^std-(\d+)$/i);
      const isCleanSeq = match && parseInt(match[1], 10) > 19 && parseInt(match[1], 10) < 10000;
      if (isCleanSeq) {
        currentSeq = Math.max(currentSeq, parseInt(match[1], 10));
      } else {
        currentSeq += 1;
        const newId = `std-${String(currentSeq).padStart(3, '0')}`;
        const oldId = s.id;
        console.log(`[MIGRATION] Reassigning non-standard student ID ${oldId} -> ${newId} (${s.name})`);
        await StudentModel.updateOne({ _id: s._id }, { $set: { id: newId } });
        if (oldId) {
          await AttendanceRecordModel.updateMany({ studentId: oldId }, { $set: { studentId: newId } });
        }
      }
    }

    console.log('[MIGRATION] Student sequence standardization completed successfully! All students sequenced std-001 onwards.');
  } catch (err) {
    console.error('[MIGRATION] Error during student sequence standardization:', err);
  }
}

/**
 * Returns the next available sequential student ID (e.g. std-020, std-021, etc.)
 */
async function getNextStudentSequenceId() {
  let maxNum = 19;
  if (mongoose.connection.readyState === 1) {
    const allStudents = await StudentModel.find({}, 'id').lean();
    for (const s of allStudents) {
      const match = String(s.id || '').match(/^std-(\d+)$/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num < 10000 && num > maxNum) {
          maxNum = num;
        }
      }
    }
  }
  return `std-${String(maxNum + 1).padStart(3, '0')}`;
}

async function autoSeedIfEmpty() {
  try {
    // Seed and standardize enrolled students sequence std-001 through std-019
    await syncAndMigrateStudentSequence();

    // Clean up any stray admission form entries accidentally stored in InquiryModel
    await InquiryModel.deleteMany({
      $or: [
        { courseInterest: { $regex: /\[ADMISSION FORM/i } },
        { message: { $regex: /Official Admission Form Application/i } },
      ],
    });

    // Ensure all inquiry documents in MongoDB Atlas have the 'source' and 'attribution' field populated
    const unassignedInquiries = await InquiryModel.find({ $or: [{ source: { $exists: false } }, { source: '' }, { source: null }] });
    for (const inq of unassignedInquiries) {
      const detectedSource = (inq.message && inq.message.toLowerCase().includes('pop-up'))
        ? 'Pop-up Quick Enquiry Form'
        : 'Contact Form';
      await InquiryModel.updateOne({ _id: inq._id }, { $set: { source: detectedSource } });
    }

    const inquiriesWithoutAttribution = await InquiryModel.find({
      $or: [{ attribution: { $exists: false } }, { attribution: null }, { 'attribution.source': { $exists: false } }],
    });
    for (const inq of inquiriesWithoutAttribution) {
      const resolved = resolveLeadSource(inq.attribution || {});
      const fallbackSource =
        inq.source && inq.source !== 'Contact Form' && inq.source !== 'Pop-up Quick Enquiry Form'
          ? inq.source
          : resolved;
      await InquiryModel.updateOne(
        { _id: inq._id },
        {
          $set: {
            attribution: {
              source: fallbackSource || 'Direct',
              utm_source: inq.attribution?.utm_source || '',
              utm_medium: inq.attribution?.utm_medium || '',
              utm_campaign: inq.attribution?.utm_campaign || '',
              utm_content: inq.attribution?.utm_content || '',
              utm_term: inq.attribution?.utm_term || '',
              fbclid: inq.attribution?.fbclid || '',
              gclid: inq.attribution?.gclid || '',
              referrer: inq.attribution?.referrer || '',
              landing_page: inq.attribution?.landing_page || '/',
            },
          },
        }
      );
    }

    // (Removed: deleting admissions that share email + course + form type. Students who
    //  left the email blank, or applied twice, lost real applications on every restart.)

    // Seed the official articles only into an empty collection. Existing posts are never
    // deleted here: wiping and reseeding whenever there were fewer than 6 posts or one had
    // empty content destroyed every admin-written article on restart.
    const blogCount = await BlogPostModel.countDocuments();

    if (blogCount === 0) {
      await BlogPostModel.insertMany([
        {
          id: "1775517370006",
          slug: "best-music-production-course-in-pune-2026",
          title: "Best Music Production Course in Pune 2026: The Complete Guide",
          excerpt: "Everything you need to know about music production training in Pune - from course structure and tools to career paths and fees.",
          category: "ACADEMY NEWS",
          authorName: "Soundabode",
          authorRole: "Academy Editorial",
          metaTitle: "Best Music Production Course in Pune 2026 | Soundabode",
          metaDescription: "Looking for the best music production course in Pune? Discover Soundabode Academy's 4-level program - Ableton Live, real studios & internships. Enroll now.",
          coverImage: "https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?q=80&w=1200&auto=format&fit=crop",
          ogImage: "https://soundabode.com/Assets/og-music-production-pune.jpg",
          focusKeyword: "best music production course in pune",
          publishedAt: "2026-08-01",
          readTimeMinutes: 6,
          isFeatured: true,
          tags: ["Music Production", "Pune", "Ableton Live", "Audio Engineering"],
          content: `
            <p>If you have been searching for the best music production course in Pune, you are already one step closer to a career you will love. Pune has quietly become one of India's fastest-growing cities for music and audio education - and for good reason. Between its thriving live music culture, the rise of independent artists, and a booming demand for OTT and gaming audio, the timing to start learning has never been better.</p>
            <p>This guide breaks down everything you need to know: what to look for in a course, what topics are covered, career paths available, and why Soundabode Academy in Pimple Saudagar is consistently regarded as Pune's most hands-on music production school.</p>
            <h3>Why Pune Is a Hub for Music Production Education</h3>
            <p>Maharashtra has the highest number of music production colleges in India, and Pune sits at the heart of that ecosystem. The city combines a large student population with access to the entertainment industry - from Bollywood-adjacent production houses to independent studios working on Marathi cinema and commercial jingles.</p>
            <p>More importantly, Pune's music producers are increasingly working in areas that have nothing to do with film: gaming audio, podcast production, brand films, live electronic music, and social media content. This diversity of demand means a well-trained graduate from Pune can find opportunities both locally and across India.</p>
            <h3>What to Look for in a Music Production Course</h3>
            <p>Before enrolling anywhere, evaluate a course against these non-negotiable criteria:</p>
            <ul>
              <li><strong>Real studio training:</strong> You should be practicing on acoustically treated rooms and industry-standard monitors - not just headphones at home.</li>
              <li><strong>Curriculum depth:</strong> A quality course goes from DAW basics all the way through sound design, mixing, and mastering. Avoid programs that stop at beginner level.</li>
              <li><strong>Industry-relevant tools:</strong> Ableton Live, Kontakt, Serum, Ozone, and Waves are used in the real world. Make sure your course teaches these.</li>
              <li><strong>Internship or project exposure:</strong> Theory without practice is incomplete. Look for programs that include actual client projects or studio internships.</li>
              <li><strong>Certified instructors:</strong> Your teachers should be active producers or engineers, not just academics.</li>
            </ul>
            <h3>Soundabode Academy: Pune's Most Hands-On Music Production Program</h3>
            <p>Located at Vision 9 Mall, Pimple Saudagar, Soundabode Academy offers a structured 4-level program that takes students from absolute beginner to professional-grade producer and audio engineer.</p>
            <p><strong>Level 1 - Beginner: Music Production & Audio Workstation (3 + 1 months)</strong><br />This level introduces Ableton Live 11, music theory fundamentals, beat-making, sampling techniques, and full song structure. By the end, students produce their first complete track. No prior experience required. Fee: ₹60,000.</p>
            <p><strong>Level 2 - Intermediate: Pre-Degree in Electronic Music Production (3 + 1 months)</strong><br />Students go deeper into advanced arrangement, professional sound layering, and creative synthesis using Serum, Massive, and the Arturia V Collection. This level separates hobbyists from developing professionals. Fee: ₹60,000.</p>
            <p><strong>Level 3 - Expert: Diploma in Audio Engineering (4 months)</strong><br />Studio-grade training on Kontakt instruments, Moog and Nord synthesizers, and modular setups. Students develop the engineer's ear - understanding signal flow, studio routing, and advanced processing. Fee: ₹60,000.</p>
            <p><strong>Level 4 - Advanced Mixing & Mastering (3 + 1 months)</strong><br />The professional finish. Students master their tracks using Ozone, Waves, and RX7 - the same tools used in commercial release pipelines. Graduates leave ready to deliver release-quality audio. Fee: ₹60,000.</p>
            <p>📌 <em>Seats are limited. Pay ₹35,000 to reserve your place. Visit soundabode.com/enroll or call 997-501-6189.</em></p>
            <h3>What Tools Will You Learn?</h3>
            <p>Soundabode's curriculum covers the full professional toolkit:</p>
            <ul>
              <li>Ableton Live 12 Suite (industry standard for electronic music)</li>
              <li>Kontakt & Reaktor (Native Instruments flagship samplers)</li>
              <li>Spectrasonics Omnisphere (industry's premier synthesis workstation)</li>
              <li>Arturia V Collection (classic synth emulations)</li>
              <li>Moog & Nord hardware synthesizers</li>
              <li>Ozone, Waves, and iZotope RX7 (mastering and restoration)</li>
              <li>SoundGym and Syntorial (ear training tools)</li>
            </ul>
            <h3>Career Paths After a Music Production Course in Pune</h3>
            <p>Completing a structured music production program opens doors across multiple industries:</p>
            <ul>
              <li><strong>Music Producer:</strong> Create and develop original tracks for artists, labels, streaming, and sync licensing.</li>
              <li><strong>Audio Engineer:</strong> Work in recording studios, post-production houses, or as a freelance mixer.</li>
              <li><strong>Sound Designer:</strong> Create audio assets for gaming, apps, installations, and video content.</li>
              <li><strong>Film & TV Composer:</strong> Score original music for OTT series, films, and advertisements.</li>
              <li><strong>Live Sound Engineer:</strong> Manage audio for concerts, events, and corporate productions.</li>
              <li><strong>Content Creator:</strong> Produce music for your own YouTube, Instagram, or podcast channels.</li>
            </ul>
            <h3>Music Production Course Fees in Pune: What to Expect</h3>
            <p>Courses in Pune range from short certificate programs (₹15,000–30,000) to comprehensive diplomas (₹60,000–2,40,000 for full multi-level paths). At Soundabode, each level is ₹60,000 - and includes internship components in three of the four levels, giving you real-world credit that is hard to put a price on.</p>
            <p>Flexible installment plans are available. You can start with as little as ₹35,000 to secure your seat.</p>
            <h3>Frequently Asked Questions</h3>
            <p><strong>Do I need to know music theory to start?</strong><br />No. Soundabode's Level 1 is designed for absolute beginners. You will learn everything from scratch, including basic music theory as it applies to production.</p>
            <p><strong>Which DAW does Soundabode teach?</strong><br />The core DAW is Ableton Live - the industry's preferred tool for electronic music production and live performance. Students also gain exposure to other professional software throughout the program.</p>
            <p><strong>Is there a certificate at the end?</strong><br />Yes. Upon completing all four levels, students receive the Soundabode Diploma in Audio Engineering - a credential recognized within Pune's music and production community.</p>
            <p><strong>Can I join from Level 2 or 3 if I already have experience?</strong><br />Absolutely. You can enter at any level based on your existing skillset. Soundabode's team will assess your background and recommend the right entry point.</p>
            <p>📌 <em>Ready to start? Visit soundabode.com or WhatsApp +91 99750 16189 to book your free demo session.</em></p>
          `
        },
        {
          id: "1775517372114",
          slug: "how-to-become-a-dj-in-india-2026",
          title: "How to Become a DJ in India in 2026: Step-by-Step Guide for Beginners",
          excerpt: "The complete roadmap from zero experience to your first paid gig - equipment, training, branding, and earning potential.",
          category: "DJING",
          authorName: "Soundabode",
          authorRole: "Academy Editorial",
          metaTitle: "How to Become a DJ in India 2026 | Soundabode Academy",
          metaDescription: "Want to become a DJ in India? Learn the exact steps, equipment, training, and career path to go from beginner to performing DJ. Soundabode's guide covers it all.",
          coverImage: "https://images.unsplash.com/photo-1516450360452-9312f5e86fc7?q=80&w=1200&auto=format&fit=crop",
          ogImage: "https://soundabode.com/Assets/og-dj-india.jpg",
          focusKeyword: "become a dj in india",
          publishedAt: "2026-08-02",
          readTimeMinutes: 7,
          isFeatured: true,
          tags: ["DJing", "Pioneer CDJ", "India DJ Career", "rekordbox"],
          content: `
            <p>DJing in India is no longer a niche hobby - it is a legitimate, well-paying career path. From rooftop parties in Mumbai to massive festival stages, the demand for skilled DJs has exploded over the last five years. Yet most beginners have no idea where to start. Should you buy gear first? Watch YouTube tutorials? Join a course?</p>
            <p>This guide walks you through exactly how to become a DJ in India - from zero to your first paid gig - with honest advice on what works and what is a waste of time and money.</p>
            <h3>Step 1: Understand What DJing Actually Involves</h3>
            <p>Before investing in gear or courses, know what you are getting into. A DJ's job is to read a crowd and create a seamless musical journey - not just press play on tracks. The core skills you need to develop are:</p>
            <ul>
              <li><strong>Beatmatching:</strong> Aligning the beats of two tracks so they blend without clashing.</li>
              <li><strong>EQing:</strong> Adjusting bass, mid, and treble frequencies as tracks mix together so the overall sound remains balanced.</li>
              <li><strong>Harmonic mixing:</strong> Blending tracks that are musically compatible in key, so transitions sound musical rather than jarring.</li>
              <li><strong>Crowd reading:</strong> Knowing when to build energy, drop the beat, or take the room in a new direction.</li>
              <li><strong>Track selection:</strong> Building a library of music and knowing which songs work in which moments.</li>
            </ul>
            <h3>Step 2: Choose Your Equipment Path</h3>
            <p>You do not need to spend a fortune on gear before you can learn. Here is how the equipment ladder works in India:</p>
            <p><strong>Starter Setup (₹20,000–50,000):</strong> A MIDI controller like the Pioneer DDJ-200 or DDJ-400 connected to a laptop running rekordbox or Traktor. This is the right starting point for learning fundamentals at home.</p>
            <p><strong>Intermediate Setup (₹1,00,000+):</strong> Moving to a Pioneer CDJ-2000 and DJM mixer setup - the industry standard in clubs worldwide. Learning on CDJs is essential if you plan to perform at professional venues.</p>
            <p><strong>Live Performance Setup:</strong> Many professional DJs integrate Ableton Live with their CDJ setup for advanced mashups, live remixing, and original production playback.</p>
            <p>📌 <em>At Soundabode Academy in Pune, all training is conducted on Pioneer CDJ-2000s and professional DJM mixers - the same gear you will find in clubs across India.</em></p>
            <h3>Step 3: Learn the Fundamentals - Properly</h3>
            <p>YouTube can teach you the theory of beatmatching. But it cannot give you the repetition, feedback, and structured progression that turns a beginner into a confident performer.</p>
            <p>What to Cover in a DJ Beginner Course:</p>
            <ul>
              <li>Basic DJ setup and signal flow</li>
              <li>Beatmatching by ear - without sync button as a crutch</li>
              <li>EQ mixing and gain staging</li>
              <li>Track structure: drops, breakdowns, intros, outros</li>
              <li>Looping and hot cues for live creativity</li>
              <li>Pioneer rekordbox for library management and preparation</li>
              <li>Reading BPM, key, and waveform displays</li>
              <li>Your first 30-minute live set</li>
            </ul>
            <h3>Step 4: Enroll in a Structured DJ Course in Pune</h3>
            <p>If you are based in or near Pune, Soundabode Academy offers India's most performance-focused DJ training program.</p>
            <p><strong>Level 1 - Basic DJ Training (2 months | ₹35,000):</strong> Fundamentals: beatmatching, EQing, track structure, and your first live set on Pioneer gear. Start with ₹20,000 to secure your seat.</p>
            <p><strong>Level 2 - Pro DJ Training (4 months | ₹60,000):</strong> Advanced mixing, harmonic blending, digital DJ setups, and performance techniques that separate working DJs from hobbyists.</p>
            <p><strong>Level 3 - Professional Performance Path (Mentored | Included):</strong> Artist profile development, mixtape creation, press kit preparation, and gig strategy. Students perform at Soundabode's partner venues in Pune.</p>
            <h3>Step 5: Build Your DJ Identity</h3>
            <p>Becoming a DJ in India is not just about technical skills - it is about becoming an artist with a recognizable identity.</p>
            <ul>
              <li><strong>Pick your genre:</strong> House, techno, hip-hop, Bollywood remixes, commercial pop - find the sound you love deeply.</li>
              <li><strong>Build a DJ name:</strong> Short, memorable, easy to pronounce in Hindi and English.</li>
              <li><strong>Create mixes:</strong> Regular SoundCloud or Mixcloud uploads show promoters your sound.</li>
              <li><strong>Photograph and video:</strong> Even basic smartphone content from your practice sessions builds your social proof.</li>
            </ul>
            <h3>Step 6: Get Your First Gig</h3>
            <ul>
              <li><strong>College events and private parties:</strong> Great first gigs. Low stakes, good practice.</li>
              <li><strong>Local restaurants and lounges:</strong> Many Pune venues run DJ nights and actively look for new talent.</li>
              <li><strong>Festival and club circuit:</strong> Requires reputation and consistency - where Soundabode's venue network helps.</li>
            </ul>
            <h3>How Much Does a DJ Earn in India?</h3>
            <ul>
              <li>Beginner DJ (local parties, college events): ₹3,000–10,000 per gig</li>
              <li>Mid-level DJ (lounges, corporate events): ₹15,000–50,000 per gig</li>
              <li>Professional club DJ (city circuit): ₹50,000–2,00,000+ per gig</li>
              <li>Festival headliner (NH7 Weekender, Sunburn scale): ₹5,00,000+</li>
            </ul>
            <p>📌 <em>Ready to start DJing? Book your free demo session at Soundabode Academy, Pimple Saudagar, Pune. Call +91 99750 16189 or visit soundabode.com.</em></p>
          `
        },
        {
          id: "1775517373560",
          slug: "music-producer-salary-in-india-2026",
          title: "Music Producer Salary in India 2026: What You Can Realistically Earn",
          excerpt: "Honest, level-wise salary data for freelancers, studio producers, and film composers across Indian cities.",
          category: "PRODUCTION",
          authorName: "Soundabode",
          authorRole: "Academy Editorial",
          metaTitle: "Music Producer Salary in India 2026 | Soundabode Academy",
          metaDescription: "How much does a music producer earn in India in 2026? Get honest, level-wise salary data for freelancers, studio producers, and film composers across Indian cities.",
          coverImage: "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?q=80&w=1200&auto=format&fit=crop",
          ogImage: "https://soundabode.com/Assets/og-producer-salary.jpg",
          focusKeyword: "music producer salary in india",
          publishedAt: "2026-08-03",
          readTimeMinutes: 5,
          isFeatured: true,
          tags: ["Music Producer Salary", "Career Guide", "India Music Industry"],
          content: `
            <p>One of the first questions anyone considers before pursuing a career in music production is: can I actually make money doing this? The honest answer in 2026 is yes - but your earnings depend heavily on your skill level, specialization, city, and the clients you target.</p>
            <p>India's music industry is valued at over ₹2,600 crores and growing at approximately 15% annually, fueled by OTT content, independent music, gaming audio, brand films, and a booming podcast landscape.</p>
            <h3>Music Producer Salary in India: Level-by-Level Breakdown</h3>
            <p><strong>Beginner / Fresher Music Producer (0–2 years experience)</strong></p>
            <ul>
              <li>Freelance jingles and social media content: ₹5,000–20,000 per project</li>
              <li>Studio assistant / junior producer: ₹15,000–25,000 per month</li>
              <li>Content creation music (YouTube, reels): ₹10,000–30,000 per month (volume-based)</li>
            </ul>
            <p>The key at this stage is building your portfolio and getting real credits on published work, even if the pay is modest.</p>
            <p><strong>Mid-Level Music Producer (2–5 years experience)</strong></p>
            <ul>
              <li>Independent artist projects: ₹30,000–80,000 per track</li>
              <li>Corporate audio and brand films: ₹50,000–1,50,000 per project</li>
              <li>Television and OTT background scoring: ₹40,000–1,20,000 per episode</li>
              <li>Studio producer (employed): ₹35,000–60,000 per month</li>
            </ul>
            <p><strong>Senior / Professional Music Producer (5+ years)</strong></p>
            <ul>
              <li>Bollywood film scores: ₹2,00,000–15,00,000+ per project</li>
              <li>International sync licensing: ₹1,00,000–5,00,000+ per placement</li>
              <li>Live events and concert production: ₹1,00,000–5,00,000+ per event</li>
              <li>Senior employed producer: ₹80,000–2,00,000 per month</li>
            </ul>
            <h3>How Location Affects Music Producer Earnings in India</h3>
            <ul>
              <li><strong>Mumbai:</strong> Highest earning potential. Direct access to Bollywood, advertising agencies, and major studios.</li>
              <li><strong>Bangalore:</strong> Strong market for gaming audio, tech brand content, and indie music.</li>
              <li><strong>Pune:</strong> Growing hub with proximity to Mumbai. Strong local demand for event audio, Marathi content, and independent music.</li>
              <li><strong>Delhi:</strong> Strong corporate and live events market.</li>
              <li><strong>Chennai / Hyderabad:</strong> Regional film industries offer significant opportunities.</li>
            </ul>
            <h3>Specializations That Command Higher Pay</h3>
            <ol>
              <li><strong>Mixing & Mastering Engineer:</strong> Skilled mastering engineers charge ₹5,000–50,000 per track.</li>
              <li><strong>Film and OTT Composer:</strong> Established composers earn ₹5,00,000–25,00,000 per season.</li>
              <li><strong>Gaming Audio Producer:</strong> ₹3,00,000–12,00,000 annually at established studios.</li>
              <li><strong>Live Electronic Music (DJ-Producer):</strong> ₹50,000–5,00,000+ per performance.</li>
            </ol>
            <h3>Freelance vs. Employed: Which Path Pays More?</h3>
            <p>A realistic progression for a Soundabode graduate:</p>
            <ul>
              <li>Year 1: Studio assistant or part-time freelance. ₹20,000–35,000/month.</li>
              <li>Year 2–3: Mix of employment and freelance. ₹40,000–80,000/month.</li>
              <li>Year 4–5: Full freelance or senior role. ₹80,000–1,50,000+/month.</li>
              <li>Year 6+: Premium clients, sync deals. Significant income growth.</li>
            </ul>
            <h3>How to Increase Your Earnings as a Music Producer in India</h3>
            <ul>
              <li><strong>Specialize:</strong> Mixing engineers and composers are paid more than generalists.</li>
              <li><strong>Build in public:</strong> Post work on SoundCloud, YouTube, and Instagram.</li>
              <li><strong>Get on sync licensing platforms:</strong> Musicbed, Artlist, and Pond5 generate passive income.</li>
              <li><strong>Serve the OTT boom:</strong> Develop relationships with post-production houses.</li>
              <li><strong>Teach:</strong> Supplement income through private coaching or workshops.</li>
            </ul>
            <h3>Is a Music Production Course Worth the Investment?</h3>
            <p>At Soundabode, each level costs ₹60,000. The full 4-level program totals ₹2,40,000. Compare this to potential first-year freelance income of ₹2,40,000–4,80,000 and the long-term ceiling - the math is straightforward for someone committed to the career.</p>
            <p>📌 <em>Invest in your music production career. Start at Soundabode Academy, Pimple Saudagar, Pune. Call +91 99750 16189 or visit soundabode.com/enroll.</em></p>
          `
        },
        {
          id: "1775517375303",
          slug: "how-to-learn-ableton-live-in-india-2026",
          title: "How to Learn Ableton Live in India 2026: The Beginner's Complete Guide",
          excerpt: "A structured learning path for India's most popular DAW - from first install to your first finished track.",
          category: "PRODUCTION",
          authorName: "Soundabode",
          authorRole: "Academy Editorial",
          metaTitle: "Learn Ableton Live in India 2026 | Soundabode Academy",
          metaDescription: "New to Ableton Live? Learn how to get started, what to study, and how professional training in Pune gives you a structured path from beginner to working producer.",
          coverImage: "https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?q=80&w=1200&auto=format&fit=crop",
          ogImage: "https://soundabode.com/Assets/og-ableton-live.jpg",
          focusKeyword: "learn ableton live",
          publishedAt: "2026-08-04",
          readTimeMinutes: 6,
          isFeatured: true,
          tags: ["Ableton Live 12", "DAW Tutorial", "Music Production India"],
          content: `
            <p>Ableton Live is the world's most popular DAW for electronic music production and live performance. Whether you want to produce EDM, hip-hop, ambient music, or film scores, Ableton Live is the tool professionals trust - and it is the core DAW taught at Soundabode Academy in Pune.</p>
            <p>But getting started with Ableton can feel overwhelming. There are two views (Session and Arrangement), an ocean of clips, racks, effects, MIDI editors, and automation lanes. Where do you even begin?</p>
            <h3>Why Ableton Live Is the Right DAW to Learn in India</h3>
            <ul>
              <li><strong>Industry standard for electronic music:</strong> House, techno, hip-hop, and experimental genres are almost universally produced in Ableton.</li>
              <li><strong>Session View:</strong> Ableton's unique clip-launching grid is used by live performers, DJs, and producers.</li>
              <li><strong>Max for Live integration:</strong> Access to thousands of community-built devices.</li>
              <li><strong>Cross-platform:</strong> Available on both Mac and Windows.</li>
              <li><strong>Industry employment:</strong> Virtually every music production studio lists Ableton as a required skill.</li>
            </ul>
            <h3>The Two Views of Ableton Live</h3>
            <p><strong>Session View:</strong> A grid of clips arranged in tracks and scenes. Used for improvisation, live performance, beat-making, and experimenting with ideas. Think of it as a musical sandbox.</p>
            <p><strong>Arrangement View:</strong> A traditional linear timeline. Used for completing a track, arranging sections, and preparing for export or release.</p>
            <p><em>Professional workflow:</em> Most producers develop ideas in Session View, then move them into Arrangement View to finish the track.</p>
            <h3>Core Ableton Live Concepts to Learn (In Order)</h3>
            <p><strong>Stage 1: Setup and Navigation (Week 1–2)</strong><br />Installing Ableton Live Suite, understanding the interface (Mixer, Clip Editor, Device view), setting up audio interface/MIDI keyboard, and basic recording.</p>
            <p><strong>Stage 2: Beat Making and Sound Design (Week 3–6)</strong><br />Drum rack for beat programming, synthesis (Wavetable & Operator), sampling techniques, MIDI effects (Arpeggiator, Scale), and building a complete 16-bar groove.</p>
            <p><strong>Stage 3: Song Structure and Arrangement (Week 7–10)</strong><br />Moving clips from Session to Arrangement View, automation (volume, filter, effects), song sections (intro, build, drop, breakdown), and finishing your first complete track.</p>
            <p><strong>Stage 4: Mixing in Ableton Live (Week 11–14)</strong><br />Gain staging, EQ Eight, compression (Compressor & Glue Compressor), reverb and delay depth, sidechain compression, and cohesive mixdowns.</p>
            <p><strong>Stage 5: Advanced Tools and Export (Week 15+)</strong><br />Max for Live, third-party VST plugins (Serum, Vital), exporting stems, and preparing release-ready WAV files.</p>
            <h3>Can You Learn Ableton Live on YouTube Alone?</h3>
            <p>Yes - up to a point. The problem is that self-teaching typically produces knowledge gaps, bad workflow habits, lack of mix feedback, and no structured progression. This is where structured studio training like Soundabode's program changes the outcome.</p>
            <h3>Learning Ableton Live at Soundabode Academy, Pune</h3>
            <ul>
              <li><strong>Level 1:</strong> Ableton fundamentals, Session View, beat-making, first complete track.</li>
              <li><strong>Level 2:</strong> Advanced sound design with Serum and Arturia, arrangement, complex automation.</li>
              <li><strong>Level 3:</strong> Professional signal chains, studio-grade processing, Kontakt integration.</li>
              <li><strong>Level 4:</strong> Final mixdown and mastering with Ozone and Waves from within Ableton sessions.</li>
            </ul>
            <h3>Frequently Asked Questions</h3>
            <p><strong>Is Ableton Live good for beginners?</strong><br />Yes - but it has a steeper learning curve than FL Studio. The investment is worth it for both production and live performance.</p>
            <p><strong>Which version should I get?</strong><br />Ableton Live Suite is the professional choice - it includes all instruments, effects, and Max for Live.</p>
            <p><strong>Can Ableton be used for Bollywood music production?</strong><br />Absolutely. Ableton handles orchestral arrangement, Indian instrument sampling via Kontakt, and hybrid electronic-acoustic production.</p>
            <p><strong>How long does it take to learn professionally?</strong><br />With consistent practice and structured training, expect 3–6 months to reach professional beginner level and 1–2 years for genuine professional-grade skills.</p>
            <p>📌 <em>Learn Ableton Live on professional studio equipment with certified trainers. Visit soundabode.com or call +91 99750 16189 to book your demo session.</em></p>
          `
        },
        {
          id: "1775517376741",
          slug: "audio-engineering-course-in-india-2026",
          title: "Audio Engineering Course in India 2026: Career Scope, Skills & How to Get Started",
          excerpt: "Everything you need to know about audio engineering careers, skills, and India's best diploma program in Pune.",
          category: "ACADEMY NEWS",
          authorName: "Soundabode",
          authorRole: "Academy Editorial",
          metaTitle: "Audio Engineering Course in India 2026 | Soundabode",
          metaDescription: "Thinking about an audio engineering course in India? Discover the career scope, salary potential, top skills to learn, and Pune's best diploma program at Soundabode.",
          coverImage: "https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?q=80&w=1200&auto=format&fit=crop",
          ogImage: "https://soundabode.com/Assets/og-audio-engineering.jpg",
          focusKeyword: "audio engineering course in india",
          publishedAt: "2026-08-05",
          readTimeMinutes: 7,
          isFeatured: true,
          tags: ["Audio Engineering", "Diploma", "Sound Design", "Pune Studio"],
          content: `
            <p>India's entertainment and media industries are creating a surge in demand for trained audio engineers - and yet the supply of genuinely skilled professionals remains far short of what the market needs. If you are considering an audio engineering course in India, the timing and the opportunity are both excellent.</p>
            <h3>What Is Audio Engineering?</h3>
            <p>Audio engineering is the technical and creative discipline of capturing, shaping, mixing, and delivering sound. An audio engineer's job spans every stage of the production pipeline.</p>
            <p>Audio engineers work in:</p>
            <ul>
              <li><strong>Recording studios:</strong> Setting up and operating recording sessions.</li>
              <li><strong>Post-production houses:</strong> Editing, mixing, and mastering audio for films, OTT series, and advertisements.</li>
              <li><strong>Live sound:</strong> Operating PA systems and monitoring for concerts and events.</li>
              <li><strong>Broadcast:</strong> Managing audio for television, radio, and live streaming.</li>
              <li><strong>Gaming:</strong> Creating and implementing sound assets for video games.</li>
            </ul>
            <h3>Why the Demand for Audio Engineers in India Is Growing</h3>
            <ul>
              <li><strong>OTT explosion:</strong> Netflix, Amazon Prime, Hotstar, and 10+ major platforms producing original Indian content.</li>
              <li><strong>Independent music boom:</strong> Artists releasing music without labels need engineers.</li>
              <li><strong>Podcast industry:</strong> Growing at over 30% annually in India.</li>
              <li><strong>Gaming industry:</strong> Projected to reach $5 billion by 2027.</li>
              <li><strong>Live events recovery:</strong> Increased production quality investment.</li>
            </ul>
            <h3>Core Skills Covered in a Professional Audio Engineering Course</h3>
            <p><strong>Acoustics and Signal Flow:</strong> Understanding how sound behaves in a room and through a signal chain is fundamental.</p>
            <p><strong>Microphone Technique:</strong> Knowing which mic to use and where to place it is a high-leverage recording skill.</p>
            <p><strong>Digital Audio Workstations (DAWs):</strong> Ableton Live, Pro Tools, Logic Pro, or Cubase.</p>
            <p><strong>Mixing:</strong> Balancing multiple tracks using EQ, compression, reverb, delay, stereo imaging, and automation.</p>
            <p><strong>Mastering:</strong> Optimizing loudness, tonal balance, and stereo field using tools like iZotope Ozone.</p>
            <p><strong>Studio Outboard and Hardware:</strong> Understanding analog compressors, EQs, preamps, and converters.</p>
            <h3>Soundabode's Diploma in Audio Engineering</h3>
            <p>Soundabode Academy's Level 3 program - 4 months of intensive studio-based training in Pimple Saudagar, Pune.</p>
            <p>Curriculum Highlights:</p>
            <ul>
              <li>Advanced synthesizers: Moog, Nord, and modular setups</li>
              <li>Kontakt and Reaktor for sample-based sound design</li>
              <li>Studio signal chain construction</li>
              <li>Advanced microphone placement and recording</li>
              <li>Professional mixing methodology</li>
              <li>Integration of hardware and software</li>
            </ul>
            <p><em>Fee: ₹60,000. Duration: 4 months.</em></p>
            <h3>Audio Engineering vs. Music Production</h3>
            <ul>
              <li>Music producers focus on the creative side - composition, arrangement, sound selection.</li>
              <li>Audio engineers focus on the technical side - capturing, processing, mixing, and delivering sound.</li>
            </ul>
            <h3>Audio Engineering Career Paths and Salaries in India</h3>
            <ul>
              <li>Recording Engineer: ₹20,000–60,000/month or ₹5,000–30,000/session</li>
              <li>Mixing Engineer: ₹10,000–50,000/track - highest-paid specialization</li>
              <li>Mastering Engineer: ₹5,000–40,000/track - few specialists, high demand</li>
              <li>Live Sound Engineer: ₹15,000–75,000/show</li>
              <li>Post-Production Audio Engineer (OTT/Film): ₹30,000–1,50,000/month</li>
              <li>Game Audio Designer: ₹3,00,000–12,00,000/year</li>
            </ul>
            <p>📌 <em>Start your audio engineering journey at Soundabode Academy, Pune. Book a free demo at soundabode.com or WhatsApp +91 99750 16189.</em></p>
          `
        },
        {
          id: "1775556457040",
          slug: "best-music-production-course-in-india-2026-guide",
          title: "Best Music Production Course in India 2026",
          excerpt: "The Definitive Guide to Professional Audio Careers",
          category: "ACADEMY NEWS",
          authorName: "Soundabode",
          authorRole: "Academy Editorial",
          metaTitle: "Best Music Production Course in India 2026 | Soundabode",
          metaDescription: "Master Ableton Live, Sound Design, and Audio Engineering. Join Soundabode Academy's 4-level music production course in Pune or Online. Real studios & internships.",
          coverImage: "https://images.pexels.com/photos/4143420/pexels-photo-4143420.jpeg",
          ogImage: "https://images.pexels.com/photos/4143420/pexels-photo-4143420.jpeg",
          focusKeyword: "best music production course in india",
          publishedAt: "2026-08-05",
          readTimeMinutes: 8,
          isFeatured: true,
          tags: ["Music Production", "Ableton Live 12", "Berklee", "OTT Audio"],
          content: `
            <h3>Why 2026 is the Breakthrough Year for Music Producers in India</h3>
            <p>If you are searching for the best music production course in Pune, you aren't just looking for a classroom—you are looking for an entry point into a multi-billion dollar global industry. By 2026, the demand for high-quality audio has moved beyond Bollywood. From AAA gaming titles and spatial audio for OTT platforms to the explosion of independent electronic music, the world needs creators who understand the science behind the sound.</p>
            <p>Pune has emerged as the "Oxford of the East" for a reason. It offers a unique blend of a thriving indie scene and proximity to Mumbai’s commercial hub, making it the ideal location for an audio engineering diploma.</p>
            <h3>What Defines a Top-Tier Music Production School?</h3>
            <p>Before you invest in your career, ensure your chosen program meets the "Industry-Standard" checklist:</p>
            <ul>
              <li><strong>Acoustic Excellence:</strong> Are you learning in a bedroom or a professionally treated studio with high-end monitors?</li>
              <li><strong>The Pro Toolkit:</strong> Does the curriculum include Ableton Live 12, Serum, and Ozone?</li>
              <li><strong>Active Mentorship:</strong> Are your instructors' names on Spotify and film credits, or are they just reading from a textbook?</li>
              <li><strong>Path to Placement:</strong> Does the school offer internships or real-world project exposure?</li>
            </ul>
            <h3>Soundabode Academy: Pune’s Most Hands-On Music Production Program</h3>
            <p>Located in the heart of the city at Vision 9 Mall, Pimple Saudagar, Soundabode Academy isn't just a school—it’s a production powerhouse. We offer a structured 4-level journey designed to take you from "curious beginner" to "industry-ready professional."</p>
            <h3>The 4-Level Professional Roadmap</h3>
            <ul>
              <li><strong>Level 1 — Beginner: Music Production & DAW | 4 Months |</strong> Ableton Live, Beat-making</li>
              <li><strong>Level 2 — Intermediate: Electronic Music Production | 4 Months |</strong> Synthesis (Serum), Arrangement</li>
              <li><strong>Level 3 — Expert: Diploma in Audio Engineering | 4 Months |</strong> Signal Flow, Hardware Synths</li>
              <li><strong>Level 4 — Advanced: Mixing & Mastering | 4 Months |</strong> Release Standards, Ozone, Waves</li>
            </ul>
            <p><em>Note: All levels include portfolio-building modules specifically designed for international university applications (e.g., Berklee) and industry placements.</em></p>
            <p><em>Hybrid Learning Note: While our Pune campus offers elite studio access, we offer Online Music Production Courses for students across India and abroad, featuring 1-on-1 mentorship and remote studio sessions.</em></p>
            <h3>The Professional Gear You Will Master</h3>
            <ul>
              <li><strong>Software:</strong> Ableton Live 12 Suite, Arturia V Collection, Spectrasonics Omnisphere.</li>
              <li><strong>Hardware:</strong> Moog and Nord synthesizers, modular setups, and industry-standard outboard gear.</li>
              <li><strong>Ear Training:</strong> Integration with SoundGym and Syntorial to sharpen your frequency recognition.</li>
            </ul>
            <h3>Career Opportunities: Where Can You Go?</h3>
            <ul>
              <li>Music Producers & Ghost Producers for international labels.</li>
              <li>Sound Designers for the booming Indian gaming industry.</li>
              <li>Mixing & Mastering Engineers for independent artists and film scores.</li>
              <li>Live Sound Techs for major music festivals like Sunburn or VH1 Supersonic.</li>
            </ul>
            <h3>Enrollment & Fees: Invest in Your Future</h3>
            <p>Quality education is an investment. At Soundabode, each level is priced at ₹60,000, which includes internship components and studio time.</p>
            <ul>
              <li><strong>Flexible Entry:</strong> Already have experience? Skip Level 1 after a skill assessment.</li>
              <li><strong>Reserve Your Spot:</strong> Seats are strictly limited to ensure personalized attention. Secure your place with a ₹30,000 deposit.</li>
            </ul>
            <h3>Frequently Asked Questions (FAQ)</h3>
            <p><strong>1. Do I need to be a musician to join?</strong><br />Absolutely not. We teach you the "Producer's Music Theory"—the essential chords and scales you need to write hits, without needing years of classical training.</p>
            <p><strong>2. Is the diploma recognized internationally?</strong><br />Yes. The Soundabode Diploma in Audio Engineering is a mark of technical excellence recognized by studios and production houses across the industry.</p>
            <p><strong>3. Do you offer weekend batches for working professionals?</strong><br />We offer flexible scheduling including weekend slots and evening batches to accommodate both students and working professionals.</p>
            <h3>From Pune to the World: The Global Impact of Our Graduates</h3>
            <p><strong>1. The Gateway to Berklee College of Music:</strong> For those aiming for a Master’s Degree in Global Entertainment and Music Business, Soundabode provides the technical foundation required to qualify for prestigious institutions.</p>
            <p><strong>2. Indian Producers on the Global Map:</strong> Techno, House, and Lo-Fi producers signed to Anjunadeep, Drumcode, and Afterlife.</p>
            <p><strong>3. Powering Netflix & Gaming:</strong> Alumni working as sound designers for Netflix, Amazon Prime, and AAA gaming titles.</p>
            <p><strong>4. Underground Genre Mastery:</strong> Dark Psytrance, Drum and Bass, Synthwave, and heritage film audio restoration.</p>
            <p>👉 <strong>Book a Free Demo Session</strong><br />📞 Call/WhatsApp: +91 99750 16189<br />📍 Visit Us: Vision 9 Mall, Pimple Saudagar, Pune.</p>
          `
        },
      ]);
      console.log('[SUCCESS] Populated 6 official blog articles with full content in MongoDB Atlas.');
    }

    // Automatically create initial server-side backup snapshot on startup
    await createDatabaseSnapshot('startup');
  } catch (err) {
    console.warn('[WARN] Data auto-seed notice:', err.message);
  }
}

// ─── API ROUTES ────────────────────────────────────────────────────────────────
 
// AUTH ENDPOINTS

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { email, passcode } = req.body || {};
  const emailKey = (typeof email === 'string' ? email : '').trim().toLowerCase();
  const passAttempt = (typeof passcode === 'string' ? passcode : '').trim();

  if (!emailKey) {
    return res.status(400).json({ error: 'Email is required.' });
  }

  if (!passAttempt) {
    return res.status(400).json({ error: 'Passcode is required.' });
  }

  // Reject unrecognized emails immediately — no fallback
  if (!PRESET_USERS[emailKey]) {
    return res.status(401).json({ error: 'Invalid credentials. Check your email address and passcode.' });
  }

  const userConfig = PRESET_USERS[emailKey];
  const adminPass = (process.env.ADMIN_PASSCODE || '').trim();
  const expectedPass = (process.env[userConfig.passEnv] || '').trim();

  const matches = (attempt, expected) => Boolean(expected) && safeEqual(attempt, expected);

  // Authentication: email must be recognized AND passcode must match
  // either the user's specific passcode or the admin master passcode
  if (matches(passAttempt, expectedPass) || matches(passAttempt, adminPass)) {
    const userObj = { email: emailKey, name: userConfig.name, role: userConfig.role };
    const token = createSession(userObj);
    return res.json({ success: true, user: userObj, token });
  }

  return res.status(401).json({ error: 'Invalid credentials. Check your email address and passcode.' });
});

// Lets the CMS confirm its stored token is still valid (expired / re-keyed tokens get 401)
app.get('/api/auth/session', requireAuth, (req, res) => {
  res.json({ user: req.sessionUser });
});

// Change passcode — admin only
app.post('/api/auth/change-passcode', requireAuth, requireAdmin, (req, res) => {
  // Note: changing ADMIN_PASSCODE dynamically in-process is supported.
  // For permanent changes, update server/.env and restart.
  const { newPasscode } = req.body || {};
  const cleanedPasscode = typeof newPasscode === 'string' ? newPasscode.trim() : '';
  if (!cleanedPasscode) {
    return res.status(400).json({ error: 'New passcode cannot be empty.' });
  }
  // Update the runtime env value (in-process only; restarts reset to .env value)
  process.env.ADMIN_PASSCODE = cleanedPasscode;
  res.json({ success: true, message: 'Admin passcode updated for this session. Update server/.env to persist across restarts.' });
});

// Root Landing Route — public server welcome & API status
app.get('/', (req, res) => {
  const dbState = mongoose.connection.readyState;
  const dbStatusMap = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  res.json({
    name: 'Soundabode Backend API',
    status: 'online',
    version: '1.0.0',
    mongodb: dbStatusMap[dbState] || 'unknown',
    endpoints: {
      health: '/api/health',
      posts: '/api/posts',
      testSheets: '/api/test-google-sheets',
    },
  });
});

// Health Check & DB Status — public (safe, no sensitive data)
app.get('/api/health', (req, res) => {
  const dbState = mongoose.connection.readyState;
  const dbStatusMap = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  res.json({
    status: 'ok',
    mongodb: dbStatusMap[dbState] || 'unknown',
    uriConfigured: Boolean(process.env.MONGODB_URI),
  });
});


// Clear All Data — admin only
app.delete('/api/clear-all-data', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await InquiryModel.deleteMany({});
      await StudentModel.deleteMany({});
      await AdmissionModel.deleteMany({});
      await BlogPostModel.deleteMany({});
    }
    res.json({ success: true, message: 'All data purged successfully from MongoDB Atlas.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GOOGLE SHEETS FORWARDER ───────────────────────────────────────────────────
const recentForwardedLeads = new Map();

async function forwardToGoogleSheets(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object') return;

  const payload = {
    name: typeof rawPayload.name === 'string' ? rawPayload.name : '',
    fullName: typeof rawPayload.fullName === 'string' ? rawPayload.fullName : '',
    firstName: typeof rawPayload.firstName === 'string' ? rawPayload.firstName : '',
    lastName: typeof rawPayload.lastName === 'string' ? rawPayload.lastName : '',
    phone: typeof rawPayload.phone === 'string' ? rawPayload.phone : '',
    cellPhone: typeof rawPayload.cellPhone === 'string' ? rawPayload.cellPhone : '',
    email: typeof rawPayload.email === 'string' ? rawPayload.email : '',
    course: typeof rawPayload.course === 'string' ? rawPayload.course : '',
    courseInterest: typeof rawPayload.courseInterest === 'string' ? rawPayload.courseInterest : '',
    courseOpted: typeof rawPayload.courseOpted === 'string' ? rawPayload.courseOpted : '',
    source: typeof rawPayload.source === 'string' ? rawPayload.source : '',
    message: typeof rawPayload.message === 'string' ? rawPayload.message : '',
    formNo: typeof rawPayload.formNo === 'string' ? rawPayload.formNo : '',
    submittedAt: typeof rawPayload.submittedAt === 'string' ? rawPayload.submittedAt : '',
    studentId: typeof rawPayload.studentId === 'string' ? rawPayload.studentId : '',
    date: typeof rawPayload.date === 'string' ? rawPayload.date : '',
    timeSlot: typeof rawPayload.timeSlot === 'string' ? rawPayload.timeSlot : '',
    status: typeof rawPayload.status === 'string' ? rawPayload.status : '',
  };

  const rawSheetsUrl = (process.env.GOOGLE_SHEETS_URL || process.env.VITE_GOOGLE_SHEETS_URL || '').trim();

  if (!rawSheetsUrl || !rawSheetsUrl.startsWith('https://script.google.com/macros/s/')) {
    console.info('[INFO] [Google Sheets] Notice: GOOGLE_SHEETS_URL is not set or invalid.');
    return;
  }

  let validatedUrl = null;
  try {
    const parsed = new URL(rawSheetsUrl);
    if (parsed.protocol === 'https:' && parsed.hostname === 'script.google.com' && parsed.pathname.startsWith('/macros/s/')) {
      validatedUrl = parsed;
    } else {
      console.warn('[WARN] [Google Sheets] Blocked untrusted URL destination.');
      return;
    }
  } catch {
    return;
  }

  if (!validatedUrl) return;

  // Deduplication signature (30 second window)
  const isAttendance = payload.studentId && payload.date && payload.timeSlot;
  const leadId = typeof rawPayload.id === 'string' ? rawPayload.id : '';
  const cleanEmail = payload.email && payload.email !== 'N/A' ? payload.email : '';
  const cleanPhone = payload.phone || '';
  const cleanName = payload.name || payload.fullName || payload.firstName || '';
  
  const signature = isAttendance
    ? `att-${payload.studentId}-${payload.date}-${payload.timeSlot}-${payload.status}`
    : (leadId
      ? `lead-id-${leadId}`
      : `lead-${cleanPhone || cleanEmail || cleanName}-${payload.source || payload.course}`);

  const now = Date.now();
  const lastForward = recentForwardedLeads.get(signature);
  if (lastForward && now - lastForward < 30000) {
    console.log(`[INFO] [Server Google Sheets] Suppressed duplicate forward for (${signature}) within 30s`);
    return;
  }
  recentForwardedLeads.set(signature, now);

  if (recentForwardedLeads.size > 100) {
    for (const [k, ts] of recentForwardedLeads.entries()) {
      if (now - ts > 30000) recentForwardedLeads.delete(k);
    }
  }

  const leadName =
    payload.name ||
    payload.fullName ||
    `${payload.firstName} ${payload.lastName}`.trim() ||
    'Anonymous Prospect';
  const leadPhone = payload.phone || payload.cellPhone;
  const leadEmail = payload.email;
  const leadCourse =
    payload.course || payload.courseInterest || payload.courseOpted || 'General Inquiry';
  const leadSource =
    (payload.attribution && payload.attribution.source) ||
    payload.source ||
    (payload.message && payload.message.includes('Pop-up') ? 'Pop-up Quick Enquiry Form' : 'Contact Form');

  console.log('[INFO] [Server] New lead received:', leadName, leadPhone, leadCourse, `[Source: ${leadSource}]`);

  const jsonPayload = {
    fullName: String(leadName),
    name: String(leadName),
    phone: String(leadPhone),
    email: String(leadEmail),
    course: String(leadCourse),
    interest: String(leadCourse),
    courseInterest: String(leadCourse),
    source: String(leadSource),
    message: String(payload.message),
    formNo: String(payload.formNo),
    submittedAt: String(payload.submittedAt || new Date().toISOString()),
  };

  try {
    const fetchFn = globalThis.fetch || (typeof fetch !== 'undefined' ? fetch : null);
    if (!fetchFn) {
      console.error('[ERROR] [Google Sheets] Native fetch API is not available in Node environment.');
      return;
    }
    const response = await fetchFn(validatedUrl.href, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(jsonPayload),
      redirect: 'follow',
    });

    const responseText = await response.text();
    if (response.ok) {
      console.log('[SUCCESS] [Google Sheets] Apps Script Output Status:', response.status, String(responseText).slice(0, 150));
    } else {
      console.warn(
        '[WARN] [Google Sheets] Apps Script returned status:',
        response.status,
        responseText.includes('<html') ? '(Google Drive temporary notice)' : responseText.slice(0, 150)
      );
    }
  } catch (err) {
    console.error('[ERROR] [Google Sheets Error]:', err.message);
  }
}

// ─── INQUIRIES / LEADS ─────────────────────────────────────────────────────────
app.get('/api/test-google-sheets', requireAuth, requireAdmin, async (req, res) => {
  const sheetsUrl = process.env.GOOGLE_SHEETS_URL || process.env.VITE_GOOGLE_SHEETS_URL;
  if (!sheetsUrl) {
    return res.status(400).json({
      success: false,
      error: 'GOOGLE_SHEETS_URL is not set in server/.env.',
    });
  }

  await forwardToGoogleSheets({
    name: 'Test Prospect',
    phone: '9999999999',
    email: 'test@soundabode.com',
    courseInterest: 'DJ Training Course',
    source: 'Test Trigger Route',
  });

  res.json({
    success: true,
    message: 'Test lead dispatched to Google Sheets! Check server console log.',
  });
});

app.get('/api/test-attendance-sheets', requireAuth, requireAdmin, async (req, res) => {
  const sheetsUrl = process.env.GOOGLE_SHEETS_URL || process.env.VITE_GOOGLE_SHEETS_URL;
  if (!sheetsUrl) {
    return res.status(400).json({
      success: false,
      error: 'GOOGLE_SHEETS_URL is not set in server/.env.',
    });
  }

  await forwardToGoogleSheets({
    name: 'Rahul Sharma',
    phone: '9876543210',
    email: 'rahul@example.com',
    courseInterest: 'DJ Training (Batch A)',
    source: 'Student Attendance (PRESENT)',
    message: 'Date: 2026-08-14 | Slot: 11:00 AM - 01:00 PM | Status: PRESENT | Marked By: Ashu | Comments: Test attendance log',
    sheetName: 'attendence',
  });

  res.json({
    success: true,
    message: 'Test attendance record dispatched to Google Sheets! Check server console log.',
  });
});

app.get('/api/inquiries', requireAuth, async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      // Admins see every lead; everyone else only sees leads assigned to them
      const filter = req.sessionUser.role === 'admin' ? {} : { assignedTo: req.sessionUser.email };
      const inquiries = await InquiryModel.find(filter).sort({ submittedAt: -1 });
      return res.json(inquiries);
    }
    res.json([]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/inquiries', publicFormLimiter, async (req, res) => {
  // Public endpoint — contact form submissions (no auth required)
  try {
    // Only the form's own fields are accepted. Status, assignment, notes, call notes and the
    // Meta lead id are CMS-managed, so a visitor cannot pre-assign a lead or plant notes.
    const src = req.body && typeof req.body === 'object' ? req.body : {};
    const inquiryData = {
      name: cleanStr(src.name),
      email: cleanStr(src.email),
      phone: cleanStr(src.phone, 60),
      courseInterest: cleanStr(src.courseInterest) || 'General Inquiry',
      message: typeof src.message === 'string' ? src.message.trim().slice(0, 5000) : '',
      source: cleanStr(src.source, 100) || 'Contact Form',
      submittedAt: new Date().toISOString(),
      status: 'NEW',
    };
    if (!inquiryData.name) return res.status(400).json({ error: 'Name is required.' });
    // Keep the browser's id only when it is a fresh inq-<timestamp> id not already in use
    const clientId = typeof src.id === 'string' && /^inq-\d{10,16}$/.test(src.id) ? src.id : '';
    const idTaken = clientId && mongoose.connection.readyState === 1 && (await InquiryModel.exists({ id: clientId }));
    inquiryData.id = clientId && !idTaken ? clientId : `inq-${Date.now()}-${randomBytes(3).toString('hex')}`;

    // Normalize attribution and resolve source label
    const rawAttribution = src.attribution && typeof src.attribution === 'object' ? src.attribution : {};
    const resolvedSource = resolveLeadSource(rawAttribution);
    inquiryData.attribution = {
      source: resolvedSource,
      utm_source: String(rawAttribution.utm_source || ''),
      utm_medium: String(rawAttribution.utm_medium || ''),
      utm_campaign: String(rawAttribution.utm_campaign || ''),
      utm_content: String(rawAttribution.utm_content || ''),
      utm_term: String(rawAttribution.utm_term || ''),
      fbclid: String(rawAttribution.fbclid || ''),
      gclid: String(rawAttribution.gclid || ''),
      referrer: String(rawAttribution.referrer || ''),
      landing_page: String(rawAttribution.landing_page || ''),
      // Meta CAPI match quality fields (forwarded from browser)
      fbp: String(rawAttribution.fbp || ''),
      fbc: String(rawAttribution.fbc || ''),
      user_agent: String(rawAttribution.user_agent || ''),
      event_source_url: String(rawAttribution.event_source_url || ''),
    };

    // Capture server-side client IP for CAPI match quality
    const clientIp = req.headers['x-forwarded-for']
      ? String(req.headers['x-forwarded-for']).split(',')[0].trim()
      : req.socket?.remoteAddress || '';

    // Forward to Google Sheets server-side
    forwardToGoogleSheets(inquiryData);

    let savedInquiry = inquiryData;
    if (mongoose.connection.readyState === 1) {
      const inquiry = new InquiryModel(inquiryData);
      await inquiry.save();
      savedInquiry = inquiry;
      res.status(201).json(inquiry);
    } else {
      res.status(201).json(inquiryData);
    }

    // ─── Meta CAPI: Fire Lead event on new form submission (fire-and-forget) ───
    // Sends browser-captured signals (fbp, fbc, user_agent) + server-side IP
    // for maximum event match quality.
    Promise.resolve().then(async () => {
      try {
        await sendCapiEventForStatus({
          status: 'NEW',
          email: savedInquiry.email || '',
          phone: savedInquiry.phone || '',
          fbclid: savedInquiry.attribution?.fbclid || '',
          metaLeadId: savedInquiry.metaLeadId || '',
          // Match quality boosters
          clientIpAddress: clientIp,
          clientUserAgent: savedInquiry.attribution?.user_agent || req.headers['user-agent'] || '',
          fbp: savedInquiry.attribution?.fbp || '',
          fbc: savedInquiry.attribution?.fbc || '',
          eventSourceUrl: savedInquiry.attribution?.event_source_url || '',
        });
      } catch (capiErr) {
        console.error('[CAPI] Non-critical dispatch error (inquiry POST):', capiErr?.message);
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Assignable team members (no passcodes) — used by the admin's "Assign to" menus
app.get('/api/team', requireAuth, requireAdmin, (_req, res) => {
  const team = Object.entries(PRESET_USERS)
    .filter(([email]) => email !== 'admin@soundabode.com' && email !== 'devangdhakate22@gmail.com')
    .map(([email, u]) => ({ email, name: u.name, role: u.role }));
  res.json({ team, archiveReasons: ARCHIVE_REASONS });
});

app.patch('/api/inquiries/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};
    const user = req.sessionUser;
    const isAdmin = user.role === 'admin';

    // Only these fields can be changed from the CMS — never ids, attribution, etc.
    const updates = {};
    if (body.status !== undefined) {
      if (!LEAD_STATUSES.includes(body.status)) {
        return res.status(400).json({ error: 'Invalid lead status.' });
      }
      updates.status = body.status;
      updates.statusUpdatedBy = user.email;
      updates.statusUpdatedAt = new Date();
      if (body.status === 'ARCHIVED') {
        if (!ARCHIVE_REASONS.includes(body.archiveReason)) {
          return res.status(400).json({ error: 'Choose a reason before archiving this lead.' });
        }
        updates.archiveReason = body.archiveReason;
        updates.archiveNote = String(body.archiveNote || '').trim().slice(0, 500);
      } else {
        updates.archiveReason = '';
        updates.archiveNote = '';
      }
    }
    if (body.notes !== undefined) updates.notes = String(body.notes).slice(0, 5000);
    if (body.assignedTo !== undefined) {
      if (!isAdmin) {
        return res.status(403).json({ error: 'Only admins can assign leads.' });
      }
      const email = String(body.assignedTo || '').trim().toLowerCase();
      if (email && !PRESET_USERS[email]) {
        return res.status(400).json({ error: 'Unknown team member.' });
      }
      updates.assignedTo = email;
      updates.assignedToName = email ? PRESET_USERS[email].name : '';
      updates.assignedBy = email ? user.email : '';
      updates.assignedAt = email ? new Date() : null;
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'Nothing to update.' });
    }

    if (mongoose.connection.readyState === 1) {
      const filter = isAdmin ? { id } : { id, assignedTo: user.email };
      const updated = await InquiryModel.findOneAndUpdate(filter, { $set: updates }, { new: true });
      if (!updated) {
        return res.status(404).json({ error: 'Lead not found or not assigned to you.' });
      }

      // ─── Meta CAPI: Fire-and-forget event on status change ─────────────────
      // Runs AFTER res.json() — cannot block, delay, or break the CMS response.
      if (updated && updates.status) {
        Promise.resolve().then(async () => {
          try {
            await sendCapiEventForStatus({
              status: updated.status,
              email: updated.email || '',
              phone: updated.phone || '',
              fbclid: updated.attribution?.fbclid || '',
              metaLeadId: updated.metaLeadId || '',
              // Match quality: use stored browser signals from original form submission
              clientUserAgent: updated.attribution?.user_agent || '',
              fbp: updated.attribution?.fbp || '',
              fbc: updated.attribution?.fbc || '',
              eventSourceUrl: updated.attribution?.event_source_url || '',
            });
          } catch (capiErr) {
            // Non-critical: log only, never re-throw
            console.error('[CAPI] Non-critical dispatch error (inquiry PATCH):', capiErr?.message);
          }
        });
      }
      // ──────────────────────────────────────────────────────────────────────

      return res.json(updated);
    }
    res.status(503).json({ error: 'Database unavailable. Changes were not saved.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── LEAD NOTES ───────────────────────────────────────────────────────────────
// Admins can note any lead; everyone else only leads assigned to them.
app.post('/api/inquiries/:id/comments', requireAuth, async (req, res) => {
  try {
    const user = req.sessionUser;
    const text = String((req.body || {}).text || '').trim();
    if (!text) return res.status(400).json({ error: 'Write a note first.' });
    if (text.length > 1000) return res.status(400).json({ error: 'Notes can be up to 1000 characters.' });
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable. The note was not saved.' });
    }
    const filter = user.role === 'admin' ? { id: req.params.id } : { id: req.params.id, assignedTo: user.email };
    const comment = {
      id: `note-${Date.now()}-${randomBytes(3).toString('hex')}`,
      text,
      authorEmail: user.email,
      authorName: user.name,
      createdAt: new Date(),
    };
    const updated = await InquiryModel.findOneAndUpdate(filter, { $push: { comments: comment } }, { new: true });
    if (!updated) return res.status(404).json({ error: 'Lead not found or not assigned to you.' });
    res.status(201).json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// A note can be removed by the person who wrote it, or by an admin.
app.delete('/api/inquiries/:id/comments/:commentId', requireAuth, async (req, res) => {
  try {
    const user = req.sessionUser;
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable. The note was not removed.' });
    }
    const leadFilter = user.role === 'admin' ? { id: req.params.id } : { id: req.params.id, assignedTo: user.email };
    const pull = user.role === 'admin'
      ? { id: req.params.commentId }
      : { id: req.params.commentId, authorEmail: user.email };
    const updated = await InquiryModel.findOneAndUpdate(
      { ...leadFilter, comments: { $elemMatch: pull } },
      { $pull: { comments: pull } },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: 'Note not found, or you can only remove your own notes.' });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── META CAPI TEST ENDPOINT (Admin only) ──────────────────────────────────────
// Sends a test event to Meta Events Manager → Test Events tab.
// Requires META_TEST_EVENT_CODE in server/.env
app.post('/api/meta-capi/test', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await sendTestCapiEvent();
    if (result.success) {
      return res.json({
        success: true,
        message: 'Test event dispatched to Meta Events Manager. Check the Test Events tab.',
        ...result,
      });
    } else {
      return res.status(400).json({
        success: false,
        message: result.error || 'Failed to send test event.',
        ...result,
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function buildDeleteQuery(id) {
  const cleanId = String(id || '').trim();
  const conditions = [{ id: cleanId }];
  if (mongoose.Types.ObjectId.isValid(cleanId)) {
    conditions.push({ _id: new mongoose.Types.ObjectId(cleanId) });
    conditions.push({ _id: cleanId });
  }
  return { $or: conditions };
}

// ─── Student multi-course helpers ────────────────────────────────────────────
function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanStr(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

// Splits on commas NOT followed by a digit (so "50,000" stays intact) and on pipes.
const LIST_SPLIT_RE = /\s*,\s*(?!\d)|\s*\|\s*/;

function toUniqueList(arr, fallbackStr) {
  const source = Array.isArray(arr) && arr.length > 0
    ? arr
    : (typeof fallbackStr === 'string' && fallbackStr.trim() ? fallbackStr.split(LIST_SPLIT_RE) : []);
  const out = [];
  source.slice(0, 20).forEach((item) => {
    const v = cleanStr(item);
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  });
  return out;
}

function mergeLists(a, b) {
  const out = [...a];
  b.forEach((v) => {
    if (!out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  });
  return out;
}

// Whitelist incoming student payloads (blocks mass-assignment and `$` operator injection).
function sanitizeStudentPayload(body) {
  const src = body && typeof body === 'object' ? body : {};
  const courses = toUniqueList(src.courses, src.course);
  const batches = toUniqueList(src.batches, src.batch);
  const out = {
    id: cleanStr(src.id, 40),
    name: cleanStr(src.name),
    email: cleanStr(src.email).toLowerCase(),
    phone: cleanStr(src.phone, 60),
    courses,
    course: courses.join(', '),
    batches,
    batch: batches.join(' | '),
  };
  const enrolledDate = cleanStr(src.enrolledDate, 20);
  if (/^\d{4}-\d{2}-\d{2}$/.test(enrolledDate)) out.enrolledDate = enrolledDate;
  return out;
}

// Same person if emails match; a name match only counts when one side has no email.
async function findMatchingStudent(name, email) {
  const cleanEmail = cleanStr(email).toLowerCase();
  const cleanName = cleanStr(name);
  if (cleanEmail) {
    const byEmail = await StudentModel.findOne({ email: new RegExp('^' + escapeRegex(cleanEmail) + '$', 'i') });
    if (byEmail) return byEmail;
  }
  if (!cleanName) return null;
  const byName = await StudentModel.find({ name: new RegExp('^' + escapeRegex(cleanName) + '$', 'i') }).limit(5);
  return byName.find((s) => !cleanEmail || !s.email || !s.email.trim()) || null;
}

// Strip Mongo operator / dotted keys and immutable identifiers from generic update bodies.
function stripUnsafeKeys(body) {
  const out = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return out;
  Object.keys(body).forEach((k) => {
    if (k.startsWith('$') || k.includes('.') || k === '_id' || k === 'id' || k === '__v') return;
    out[k] = body[k];
  });
  return out;
}

app.delete('/api/inquiries/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (mongoose.connection.readyState === 1) {
      const result = await InquiryModel.deleteMany(buildDeleteQuery(id));
      console.log(`[DELETE] Deleted ${result.deletedCount} inquiry(ies) matching ${id}`);
    }
    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── META LEAD ADS WEBHOOK ENDPOINTS ──────────────────────────────────────────
// 1. GET: Webhook verification handshake called by Meta App Dashboard
app.get('/api/webhooks/meta-leads', (req, res) => {
  handleWebhookVerification(req, res);
});

// 2. POST: Incoming leadgen event from Meta
app.post('/api/webhooks/meta-leads', async (req, res) => {
  await handleWebhookEvent(req, res, {
    InquiryModel,
    forwardToGoogleSheets,
    broadcastLiveEvent,
    sendCapiEventForStatus,
  });
});

// 3. GET: Webhook and credentials status (for CMS Admin Meta Ads tab)
app.get('/api/webhooks/meta-leads/status', requireAuth, requireAdmin, async (req, res) => {
  const hasVerifyToken = Boolean(process.env.META_WEBHOOK_VERIFY_TOKEN);
  const hasAppSecret = Boolean(process.env.META_APP_SECRET);
  const hasPageAccessToken = Boolean(process.env.META_PAGE_ACCESS_TOKEN);
  const hasCapiToken = Boolean(process.env.META_ACCESS_TOKEN);

  // Check if the page access token is actually valid by querying the page directly
  let tokenStatus = 'unknown';
  let tokenError = '';
  if (hasPageAccessToken) {
    if (globalThis._lastMetaTokenCheck && (Date.now() - globalThis._lastMetaTokenCheck.time < 120000)) {
      tokenStatus = globalThis._lastMetaTokenCheck.status;
      tokenError = globalThis._lastMetaTokenCheck.error;
    } else {
      try {
        const rawToken = (process.env.META_PAGE_ACCESS_TOKEN || '').trim();
        const resolveToken = globalThis._resolvePageAccessToken || (async (t) => t);
        const token = await resolveToken(rawToken);
        const debugRes = await fetch(`https://graph.facebook.com/v19.0/1609738365919238?fields=id,name&access_token=${encodeURIComponent(token)}`);
        const debugData = await debugRes.json();
        if (debugData && debugData.id) {
          tokenStatus = 'valid';
          tokenError = '';
        } else if (debugData.error) {
          const isRealAuthError = debugData.error.code === 190 || debugData.error.message?.includes('expired') || debugData.error.message?.includes('Session');
          tokenStatus = isRealAuthError ? 'expired' : 'valid';
          tokenError = isRealAuthError ? (debugData.error.message || 'Token expired') : '';
        } else {
          tokenStatus = 'valid';
        }
        globalThis._lastMetaTokenCheck = { time: Date.now(), status: tokenStatus, error: tokenError };
      } catch {
        tokenStatus = 'unknown';
      }
    }
  } else {
    tokenStatus = 'missing';
  }

  res.json({
    status: 'online',
    verifyTokenConfigured: hasVerifyToken,
    appSecretConfigured: hasAppSecret,
    pageAccessTokenConfigured: hasPageAccessToken,
    capiTokenConfigured: hasCapiToken,
    tokenStatus,
    tokenError,
    verifyToken: (process.env.META_WEBHOOK_VERIFY_TOKEN || 'soundabode_leads_2024').trim(),
    webhookEndpoint: '/api/webhooks/meta-leads',
  });
});

// 4. POST: Simulate a realistic Meta Lead for immediate CMS validation
app.post('/api/webhooks/meta-leads/simulate-test', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { name, email, phone, courseInterest, campaignName, formName } = req.body || {};
    const simulatedLeadgenId = `sim_${Date.now()}`;
    const lead = await persistMetaLead({
      leadgenId: simulatedLeadgenId,
      name: name || 'Priya Sharma (Meta Test)',
      email: email || `priya.sharma${Date.now().toString().slice(-4)}@example.com`,
      phone: phone || '+91 98200 12345',
      courseInterest: courseInterest || 'Music Production & Sound Engineering',
      formName: formName || 'Instagram Instant Lead Form',
      campaignName: campaignName || 'Meta Ads Masterclass 2024',
      additionalNotes: 'Simulated Meta Lead Ad for CMS validation',
      InquiryModel,
      forwardToGoogleSheets,
      broadcastLiveEvent,
      sendCapiEventForStatus,
    });
    return res.status(201).json({ success: true, lead });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// 5. POST: Programmatically subscribe the Facebook Page to leadgen webhook
app.post('/api/webhooks/meta-leads/subscribe', requireAuth, requireAdmin, async (req, res) => {
  try {
    const pageId = req.body?.pageId || '1609738365919238';
    const result = await subscribePageToLeadWebhook(pageId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. POST: Sync — pull-based lead retrieval from Meta Graph API + cleanup
// This fetches ALL leads from ALL leadgen forms on the Facebook Page,
// then upserts any that are missing from the database.
app.post('/api/webhooks/meta-leads/sync', requireAuth, requireAdmin, async (req, res) => {
  try {
    const pageAccessToken = (process.env.META_PAGE_ACCESS_TOKEN || '').trim();
    if (!pageAccessToken) {
      return res.status(400).json({ error: 'META_PAGE_ACCESS_TOKEN is not configured in server/.env' });
    }

    const results = { pulled: 0, alreadyExists: 0, cleaned: 0, failed: 0, tokenExpired: false, details: [] };

    // Step 1: Clean up old fake "Meta Test Lead" records from the earlier bug
    const fakeTestLeads = await InquiryModel.find({
      source: 'Meta Lead Ad',
      $or: [
        { email: { $regex: /^meta\.test\.\d+@soundabode\.com$/ } },
        { name: { $regex: /^Meta Test Lead/ } },
      ],
    });
    for (const fake of fakeTestLeads) {
      await InquiryModel.deleteOne({ _id: fake._id });
      results.cleaned++;
    }

    // Step 2: Pull ALL leads from Meta's Lead Retrieval API
    const fetchAllLeads = globalThis._fetchAllLeadsFromPage;
    if (!fetchAllLeads) {
      return res.json({ success: true, ...results, error: 'Pull sync module not loaded — only cleanup performed' });
    }

    const pullResult = await fetchAllLeads('1609738365919238', pageAccessToken);

    if (pullResult.error) {
      // Check if the error is a token expiry
      const isExpired = pullResult.error.includes('expired') || pullResult.error.includes('Session') || pullResult.error.includes('190');
      results.tokenExpired = isExpired;
      console.warn(`[Meta Sync] Pull sync error: ${pullResult.error}`);
      return res.json({
        success: false,
        ...results,
        error: pullResult.error,
        tokenExpired: isExpired,
      });
    }

    console.log(`[Meta Sync] Pulled ${pullResult.leads.length} leads from ${pullResult.forms.length} forms`);

    // Step 3: Upsert each pulled lead into MongoDB (skip if already exists)
    for (const lead of pullResult.leads) {
      try {
        const existing = await InquiryModel.findOne({
          $or: [
            { metaLeadId: String(lead.leadgenId) },
            { id: `meta-${lead.leadgenId}` },
          ],
        });

        if (existing) {
          // If existing record has empty contact info, update it
          if ((!existing.email || existing.email.includes('meta.test.')) && lead.email) {
            existing.name = lead.name || existing.name;
            existing.email = lead.email;
            existing.phone = lead.phone || existing.phone;
            existing.courseInterest = lead.courseInterest || existing.courseInterest;
            existing.notes = 'Updated via Meta Pull Sync';
            await existing.save();
            results.pulled++;
            results.details.push({ leadgenId: lead.leadgenId, action: 'updated', name: lead.name });
          } else {
            results.alreadyExists++;
          }
          continue;
        }

        // New lead — persist it
        await persistMetaLead({
          leadgenId: lead.leadgenId,
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          courseInterest: lead.courseInterest,
          platform: lead.platform,
          adId: lead.adId,
          formId: lead.formId,
          formName: lead.formName,
          additionalNotes: lead.additionalNotes,
          createdTime: lead.createdTime,
          InquiryModel,
          forwardToGoogleSheets,
          broadcastLiveEvent,
          sendCapiEventForStatus,
        });
        results.pulled++;
        results.details.push({ leadgenId: lead.leadgenId, action: 'created', name: lead.name, email: lead.email });
      } catch (dbErr) {
        results.failed++;
        results.details.push({ leadgenId: lead.leadgenId, action: 'error', reason: dbErr.message });
      }
    }

    console.log(`[Meta Sync] Done: ${results.pulled} new/updated, ${results.alreadyExists} existing, ${results.cleaned} cleaned, ${results.failed} failed`);
    res.json({ success: true, ...results, forms: pullResult.forms });
  } catch (err) {
    console.error('[Meta Sync] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


// ─── ADMISSIONS ────────────────────────────────────────────────────────────────

// ─── Form numbers (SAS/V-9/DJ-1001, SAS/V-9/EMP-2001, …) ───────────────────────
// Numbers come from an atomic per-type counter, so two forms saved at the same moment can never
// share a number (reading the highest existing number and adding one could hand out the same
// number twice). Before each allocation the counter is raised to at least the highest number
// already on a form, so it continues from existing data and from any manually edited numbers.
// A number taken by a save that then fails is not reused (a gap, never a duplicate).
const CounterModel = mongoose.model('Counter', new mongoose.Schema({ _id: String, seq: Number }, { versionKey: false }));
const FORM_NO_START = { DJ: 1000, EMP: 2000 };

const formatFormNo = (formType, seq) => `SAS/V-9/${formType}-${seq}`;

async function highestFormSeq(formType) {
  let maxSeq = FORM_NO_START[formType];
  const all = await AdmissionModel.find({ formType }, { formNo: 1, _id: 0 }).lean();
  all.forEach(({ formNo }) => {
    const m = (formNo || '').match(/(?:DJ|EMP)-(\d+)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxSeq) maxSeq = n;
    }
  });
  return maxSeq;
}

// The number the next form will probably get (for the form's preview; allocates nothing)
async function peekNextFormNo(formType) {
  const type = formType === 'EMP' ? 'EMP' : 'DJ';
  if (mongoose.connection.readyState !== 1) return formatFormNo(type, FORM_NO_START[type] + 1);
  const [highest, counter] = await Promise.all([highestFormSeq(type), CounterModel.findById(`formNo-${type}`).lean()]);
  return formatFormNo(type, Math.max(highest, counter?.seq || 0) + 1);
}

// Takes the next number for a form that is being saved now
async function allocateFormNo(formType) {
  const type = formType === 'EMP' ? 'EMP' : 'DJ';
  if (mongoose.connection.readyState !== 1) return formatFormNo(type, FORM_NO_START[type] + 1);
  const key = `formNo-${type}`;
  const highest = await highestFormSeq(type);
  for (let attempt = 0; ; attempt++) {
    try {
      await CounterModel.updateOne({ _id: key }, { $max: { seq: highest } }, { upsert: true });
      const counter = await CounterModel.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { new: true, upsert: true });
      return formatFormNo(type, counter.seq);
    } catch (err) {
      // Two first-ever allocations can both try to create the counter; the loser retries once
      if (err?.code === 11000 && attempt === 0) continue;
      throw err;
    }
  }
}

// Public endpoint — lets the form preview the next form number before submitting
app.get('/api/admissions/next-form-number', async (req, res) => {
  try {
    const formType = (req.query.formType || 'DJ').toUpperCase();
    if (formType !== 'DJ' && formType !== 'EMP') {
      return res.status(400).json({ error: 'formType must be DJ or EMP' });
    }
    const formNo = await peekNextFormNo(formType);
    return res.json({ formNo });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admissions', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      const admissions = await AdmissionModel.find().sort({ submittedAt: -1 });
      return res.json(admissions);
    }
    res.json([]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admissions', publicFormLimiter, async (req, res) => {
  // Public endpoint — admission form submissions
  try {
    // Whitelist the form fields. Status, form number and submit time are always set here,
    // so a visitor can never mark themselves ENROLLED or rewrite another application.
    const src = req.body && typeof req.body === 'object' ? req.body : {};
    const formType = String(src.formType || 'DJ').toUpperCase() === 'EMP' ? 'EMP' : 'DJ';
    const admissionData = {
      formType,
      firstName: cleanStr(src.firstName),
      lastName: cleanStr(src.lastName),
      cellPhone: cleanStr(src.cellPhone, 60),
      workPhone: cleanStr(src.workPhone, 60),
      email: cleanStr(src.email),
      aadharNo: cleanStr(src.aadharNo, 40),
      fatherName: cleanStr(src.fatherName),
      address: cleanStr(src.address, 1000),
      courseOpted: cleanStr(src.courseOpted),
      tenure: cleanStr(src.tenure),
      fee: cleanStr(src.fee),
      paymentOption: ['Full Payment', '2 Easy Instalments'].includes(src.paymentOption) ? src.paymentOption : '',
      agreedToTerms: src.agreedToTerms !== false,
      signatureName: cleanStr(src.signatureName),
      photoUrl: typeof src.photoUrl === 'string' ? src.photoUrl : '',
      submittedAt: new Date().toISOString(),
      status: 'NEW',
    };
    if (!admissionData.firstName) {
      return res.status(400).json({ error: 'First name is required.' });
    }

    // Keep the browser's id only when it is a fresh adm-<timestamp> id not already in use
    // (the form uses it to update its local copy); otherwise mint one.
    const clientId = typeof src.id === 'string' && /^adm-\d{10,16}$/.test(src.id) ? src.id : '';
    const idTaken = clientId && mongoose.connection.readyState === 1 && (await AdmissionModel.exists({ id: clientId }));
    admissionData.id = clientId && !idTaken ? clientId : `adm-${Date.now()}-${randomBytes(3).toString('hex')}`;

    // ── Form number is ALWAYS assigned server-side from MongoDB ──────────────
    admissionData.formNo = await allocateFormNo(formType);
    // ─────────────────────────────────────────────────────────────────────────

    // Forward to Google Sheets server-side
    forwardToGoogleSheets({
      ...admissionData,
      source: `Official Admission Form (${formType})`,
    });

    // Attempt MongoDB save
    if (mongoose.connection.readyState === 1) {
      try {
        // create(), not an upsert: a submission must never replace an existing record
        const admission = await AdmissionModel.create(admissionData);
        const result = { ...admission.toObject(), mongoSaved: true };
        broadcastLiveEvent('ADMISSION_CREATED', result);
        return res.status(201).json(result);
      } catch (dbErr) {
        console.error('[ERROR] [Admissions] MongoDB save failed for', admissionData.id, ':', dbErr.message);
        broadcastLiveEvent('ADMISSION_CREATED', { ...admissionData, mongoSaved: false });
        return res.status(201).json({ ...admissionData, mongoSaved: false, dbError: dbErr.message });
      }
    }

    // MongoDB is not connected — log a clear warning
    console.warn('[WARN] [Admissions] MongoDB is DISCONNECTED (readyState:', mongoose.connection.readyState, '). Admission', admissionData.id, 'was NOT saved to database. Only Google Sheets received this submission.');
    broadcastLiveEvent('ADMISSION_CREATED', { ...admissionData, mongoSaved: false });
    res.status(201).json({ ...admissionData, mongoSaved: false, dbError: 'MongoDB unavailable' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/admissions/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const updates = stripUnsafeKeys(req.body);
    if (mongoose.connection.readyState === 1) {
      const updated = await AdmissionModel.findOneAndUpdate({ id: String(id) }, updates, { new: true, runValidators: true });
      if (updated && updates.status === 'ENROLLED') {
        const studentName = `${updated.firstName || ''} ${updated.lastName || ''}`.trim();
        const existingStudent = await findMatchingStudent(studentName, updated.email);

        let assignedId = existingStudent?.id;
        if (!assignedId || !/^std-\d+$/i.test(assignedId)) {
          assignedId = await getNextStudentSequenceId();
        }

        const targetCourse = cleanStr(updated.courseOpted) || (updated.formType === 'DJ' ? 'DJ Training Course' : 'EMP Production');
        const targetBatch = updated.formType === 'DJ' ? 'Regular DJ Studio Batch' : 'Regular EMP Studio Batch';

        const studentCourses = mergeLists(
          existingStudent ? toUniqueList(existingStudent.courses, existingStudent.course) : [],
          [targetCourse]
        );
        const studentBatches = mergeLists(
          existingStudent ? toUniqueList(existingStudent.batches, existingStudent.batch) : [],
          [targetBatch]
        );

        const studentData = {
          id: assignedId,
          name: existingStudent?.name || studentName,
          email: cleanStr(existingStudent?.email || updated.email).toLowerCase(),
          phone: cleanStr(existingStudent?.phone || updated.cellPhone, 60),
          course: studentCourses.join(', '),
          courses: studentCourses,
          batch: studentBatches.join(' | '),
          batches: studentBatches,
          enrolledDate: existingStudent?.enrolledDate || new Date().toISOString().split('T')[0],
        };

        const enrolledStudent = await StudentModel.findOneAndUpdate(
          { id: assignedId },
          studentData,
          { upsert: true, new: true, setDefaultsOnInsert: true }
        );
        broadcastLiveEvent('STUDENT_SAVED', enrolledStudent);
      }
      broadcastLiveEvent('ADMISSION_UPDATED', updated);
      return res.json(updated);
    }
    broadcastLiveEvent('ADMISSION_UPDATED', { id, ...updates });
    res.json({ id, ...updates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admissions/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (mongoose.connection.readyState === 1) {
      const result = await AdmissionModel.deleteMany(buildDeleteQuery(id));
      console.log(`[DELETE] Deleted ${result.deletedCount} admission(s) matching ${id}`);
      broadcastLiveEvent('ADMISSION_DELETED', { id });
    } else {
      broadcastLiveEvent('ADMISSION_DELETED', { id });
    }
    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── FEE RECEIPTS ──────────────────────────────────────────────────────────────
// MongoDB is the shared source of truth, so receipts created on one device are
// visible to every administrator after the next refresh.
app.get('/api/fees', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'MongoDB is unavailable.' });
    }
    const receipts = await FeeReceiptModel.find().sort({ date: -1, createdAt: -1 });
    res.json(receipts);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/fees', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'MongoDB is unavailable. Receipt was not saved.' });
    }
    const receiptData = req.body || {};
    if (!receiptData.id) receiptData.id = `fee-${Date.now()}`;
    const receipt = await FeeReceiptModel.findOneAndUpdate(
      { id: receiptData.id },
      receiptData,
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    );
    broadcastLiveEvent('FEE_RECEIPT_SAVED', receipt);
    res.status(201).json(receipt);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/fees/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'MongoDB is unavailable. Receipt was not updated.' });
    }
    const updates = { ...(req.body || {}) };
    delete updates.id;
    const receipt = await FeeReceiptModel.findOneAndUpdate(
      buildDeleteQuery(req.params.id), updates, { new: true, runValidators: true }
    );
    if (!receipt) return res.status(404).json({ error: 'Receipt not found.' });
    broadcastLiveEvent('FEE_RECEIPT_SAVED', receipt);
    res.json(receipt);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/fees/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'MongoDB is unavailable. Receipt was not deleted.' });
    }
    const result = await FeeReceiptModel.deleteMany(buildDeleteQuery(req.params.id));
    broadcastLiveEvent('FEE_RECEIPT_DELETED', { id: req.params.id });
    res.json({ success: true, deletedCount: result.deletedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── ATTENDANCE ────────────────────────────────────────────────────────────────
app.get('/api/attendance', requireAuth, async (req, res) => {
  try {
    const user = req.sessionUser;
    let query = {};

    // Teachers only receive records they marked (same exact rule as isAttendanceOwner)
    if (user && user.role === 'teacher') {
      const exact = (value) => new RegExp('^' + escapeRegex(String(value || '').trim()) + '$', 'i');
      query = {
        $or: [
          { markedBy: exact(user.email) },
          { markedBy: exact(user.name) },
          { markedByName: exact(user.name) },
        ],
      };
    }

    if (mongoose.connection.readyState === 1) {
      const records = await AttendanceRecordModel.find(query).sort({ updatedAt: -1 });
      return res.json(records);
    }
    res.json([]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/attendance', requireAuth, async (req, res) => {
  try {
    const src = req.body || {};
    const user = req.sessionUser;

    // Strict Server-Side Validation
    if (!src.studentId || typeof src.studentId !== 'string') {
      return res.status(400).json({ error: 'Valid student ID is required.' });
    }
    if (typeof src.date !== 'string' || !YMD_RE.test(src.date)) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required.' });
    }
    if (!src.timeSlot || typeof src.timeSlot !== 'string') {
      return res.status(400).json({ error: 'Valid time slot is required.' });
    }

    const VALID_STATUSES = ['PRESENT', 'ABSENT', 'PRACTICE_SESSION', 'GROUP_SESSION', 'NA'];
    // Only known fields are stored (no _id, ids or other fields from the request body)
    const recordData = {
      studentId: cleanStr(src.studentId, 60),
      studentName: cleanStr(src.studentName),
      studentEmail: cleanStr(src.studentEmail),
      studentPhone: cleanStr(src.studentPhone, 60),
      course: cleanStr(src.course, 300),
      batch: cleanStr(src.batch, 300),
      date: src.date,
      timeSlot: cleanStr(src.timeSlot, 60),
      status: VALID_STATUSES.includes(src.status) ? src.status : 'PRESENT',
      comment: typeof src.comment === 'string' ? src.comment.slice(0, 1000) : '',
      updatedAt: new Date().toISOString(),
    };

    // Role-based teacher identity enforcement on server
    if (user.role === 'teacher') {
      recordData.markedBy = user.email;
      recordData.markedByName = user.name;
      recordData.markedByRole = 'teacher';
    } else {
      recordData.markedBy = cleanStr(src.markedBy) || user.email;
      recordData.markedByName = cleanStr(src.markedByName) || user.name;
      recordData.markedByRole = src.markedByRole === 'teacher' ? 'teacher' : 'admin';
    }

    // Sent for a multi-course student's course entry: the same student can have two
    // courses in one slot, so the course is part of what identifies the record.
    const courseScoped = src.courseScoped === true && Boolean(recordData.course);
    const requestedId = cleanStr(src.id, 160);

    if (mongoose.connection.readyState === 1) {
      // A teacher may only update a record by id if they own it
      if (requestedId && user.role === 'teacher') {
        const byId = await AttendanceRecordModel.findOne({ id: requestedId }).lean();
        if (byId && !isAttendanceOwner(byId, user)) {
          return res.status(403).json({ error: 'Forbidden. You can only change your own attendance records.' });
        }
      }
      const slotMatch = {
        studentId: recordData.studentId,
        date: recordData.date,
        timeSlot: recordData.timeSlot,
        markedBy: recordData.markedBy,
        ...(courseScoped ? { course: recordData.course } : {}),
      };
      const query = requestedId ? { $or: [{ id: requestedId }, slotMatch] } : slotMatch;
      // The id is set only when the record is created, so re-marking a slot keeps its id
      // (it used to be replaced by each new request's id, breaking deletes from other tabs).
      const record = await AttendanceRecordModel.findOneAndUpdate(
        query,
        {
          $set: recordData,
          $setOnInsert: { id: requestedId || `att-${Date.now()}-${randomBytes(3).toString('hex')}-${recordData.studentId}` },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      broadcastLiveEvent('ATTENDANCE_SAVED', record);
      return res.status(201).json(record);
    }

    const offlineRecord = { ...recordData, id: requestedId || `att-${Date.now()}-${recordData.studentId}` };
    broadcastLiveEvent('ATTENDANCE_SAVED', offlineRecord);
    res.status(201).json(offlineRecord);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/attendance', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await AttendanceRecordModel.deleteMany({});
      broadcastLiveEvent('ATTENDANCE_PURGED', {});
      return res.json({ success: true, message: 'All attendance records purged.' });
    }
    broadcastLiveEvent('ATTENDANCE_PURGED', {});
    res.json({ success: true, message: 'Local attendance cleared.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/attendance/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.sessionUser;

    if (mongoose.connection.readyState === 1) {
      // If teacher, check ownership before deletion
      if (user.role === 'teacher') {
        const existing = await AttendanceRecordModel.findOne(buildDeleteQuery(id)).lean();
        if (existing && !isAttendanceOwner(existing, user)) {
          return res.status(403).json({ error: 'Forbidden. You can only delete your own attendance records.' });
        }
      }

      const result = await AttendanceRecordModel.deleteMany(buildDeleteQuery(id));
      console.log(`[DELETE] Deleted ${result.deletedCount} attendance record(s) matching ${id}`);
      broadcastLiveEvent('ATTENDANCE_DELETED', { id });
      return res.json({ success: true, deletedCount: result.deletedCount, id });
    }
    broadcastLiveEvent('ATTENDANCE_DELETED', { id });
    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── BLOG POSTS ────────────────────────────────────────────────────────────────
// Rebuild the static site after posts change, so new posts get real pages and
// sitemap entries. CF_DEPLOY_HOOK_URL is a Cloudflare Pages deploy hook, set in the
// Render environment (never committed). Saves within a minute share one build.
let siteRebuildTimer = null;
function scheduleSiteRebuild(reason) {
  const hookUrl = process.env.CF_DEPLOY_HOOK_URL;
  if (!hookUrl) return;
  clearTimeout(siteRebuildTimer);
  siteRebuildTimer = setTimeout(() => {
    siteRebuildTimer = null;
    const req = require('https').request(hookUrl, { method: 'POST', timeout: 30000 }, (r) => {
      r.resume();
      console.log(`[deploy-hook] site rebuild requested (${reason}): HTTP ${r.statusCode}`);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => console.warn('[deploy-hook] failed:', e.message));
    req.end();
  }, 60 * 1000);
}

app.get('/api/posts', async (req, res) => {
  // Public endpoint — blog posts visible to site visitors
  try {
    if (mongoose.connection.readyState === 1) {
      const posts = await BlogPostModel.find().sort({ publishedAt: -1 });
      return res.json(posts);
    }
    res.json([]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/posts', requireAuth, requireAdmin, async (req, res) => {
  try {
    const postData = req.body;
    if (mongoose.connection.readyState === 1) {
      const post = await BlogPostModel.findOneAndUpdate({ id: postData.id }, postData, {
        upsert: true,
        new: true,
      });
      scheduleSiteRebuild(`saved ${post.slug}`);
      return res.status(201).json(post);
    }
    res.status(201).json(postData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/posts/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (mongoose.connection.readyState === 1) {
      const result = await BlogPostModel.deleteMany(buildDeleteQuery(id));
      console.log(`[DELETE] Deleted ${result.deletedCount} blog post(s) matching ${id}`);
      if (result.deletedCount) scheduleSiteRebuild(`deleted ${id}`);
    }
    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── STUDENTS ──────────────────────────────────────────────────────────────────
app.get('/api/students', requireAuth, async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      let students = await StudentModel.find().lean();
      if (!students || students.length === 0) {
        await StudentModel.insertMany(INITIAL_STUDENT_SEED);
        students = await StudentModel.find().lean();
      }
      // Natural sort by student ID sequence (std-001, std-002, ...)
      const sorted = students.sort((a, b) => {
        const numA = parseInt((String(a.id || '').match(/^std-(\d+)$/i) || [])[1] || '999999', 10);
        const numB = parseInt((String(b.id || '').match(/^std-(\d+)$/i) || [])[1] || '999999', 10);
        if (numA !== numB) return numA - numB;
        return (a.name || '').localeCompare(b.name || '');
      });
      return res.json(sorted);
    }
    res.json(INITIAL_STUDENT_SEED);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/students', requireAuth, requireAdmin, async (req, res) => {
  try {
    const isNew = req.body && req.body.isNew === true;
    const studentData = sanitizeStudentPayload(req.body);
    if (!studentData.name) {
      return res.status(400).json({ error: 'Student name is required' });
    }
    if (mongoose.connection.readyState === 1) {
      const numMatch = String(studentData.id || '').match(/^std-(\d+)$/i);
      const numVal = numMatch ? parseInt(numMatch[1], 10) : NaN;
      const isValidSequentialId = !isNaN(numVal) && numVal > 0 && numVal < 10000;

      // New students: never trust the client-generated ID (another admin may already own it).
      if (isNew || !isValidSequentialId) {
        const existing = await findMatchingStudent(studentData.name, studentData.email);
        if (existing && existing.id && /^std-\d+$/i.test(existing.id)) {
          // Same person enrolling again: keep their record and add the new course(s).
          studentData.id = existing.id;
          studentData.courses = mergeLists(toUniqueList(existing.courses, existing.course), studentData.courses);
          studentData.course = studentData.courses.join(', ');
          studentData.batches = mergeLists(toUniqueList(existing.batches, existing.batch), studentData.batches);
          studentData.batch = studentData.batches.join(' | ');
          if (existing.enrolledDate) studentData.enrolledDate = existing.enrolledDate;
          if (!studentData.email && existing.email) studentData.email = existing.email;
          if (!studentData.phone && existing.phone) studentData.phone = existing.phone;
        } else {
          studentData.id = await getNextStudentSequenceId();
        }
      }

      const student = await StudentModel.findOneAndUpdate(
        { id: studentData.id },
        studentData,
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      broadcastLiveEvent('STUDENT_SAVED', student);
      return res.status(201).json(student);
    }
    if (!studentData.id || !/^std-\d+$/i.test(studentData.id)) {
      studentData.id = 'std-020';
    }
    broadcastLiveEvent('STUDENT_SAVED', studentData);
    res.status(201).json(studentData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── COURSE COMPLETION & UPGRADES (admin only) ───────────────────────────────
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const sameCourse = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// "Today" in the studio's timezone. The server runs in UTC (Render), which is still the previous
// day until 05:30 IST, so a completion dated today in Pune would otherwise be rejected as future.
const STUDIO_TIMEZONE = 'Asia/Kolkata';
function todayYmd() {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: STUDIO_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// Batches line up with courses by index only when both lists are the same length
// (the same rule the CMS uses to show a course's batch)
function courseLists(student) {
  const courses = toUniqueList(student.courses, student.course);
  const batches = toUniqueList(student.batches, student.batch);
  return { courses, batches, aligned: batches.length === courses.length };
}

// Appends a course, and its batch when that keeps the lists consistent: always when they
// were aligned, otherwise only if the batch is not already listed
function withCourseAdded({ courses, batches, aligned }, course, batch) {
  const nextCourses = [...courses, course];
  if (!batch) return { courses: nextCourses, batches };
  if (aligned || !batches.some((b) => sameCourse(b, batch))) return { courses: nextCourses, batches: [...batches, batch] };
  return { courses: nextCourses, batches };
}

// Writes the new lists and completions only if the student's courses and completions are
// still what we read, so two admins acting at once cannot overwrite each other.
async function saveCourseState(student, courses, batches, completions) {
  const unchanged = (value) => (Array.isArray(value) ? value : { $exists: false });
  const cleanBatches = toUniqueList(batches);
  const updated = await StudentModel.findOneAndUpdate(
    { _id: student._id, courses: unchanged(student.courses), courseCompletions: unchanged(student.courseCompletions) },
    {
      $set: {
        courses,
        course: courses.join(', '),
        batches: cleanBatches,
        batch: cleanBatches.join(' | '),
        courseCompletions: completions,
      },
    },
    { new: true }
  );
  if (updated) broadcastLiveEvent('STUDENT_SAVED', updated);
  return updated;
}

const CONFLICT_MSG = 'This student was changed by someone else. Refresh and try again.';

// The student's most recent admission form: matched by email when the student has one,
// otherwise by exact full name. Used to carry personal details onto the upgrade form.
async function findLatestAdmissionFor(student) {
  const email = cleanStr(student.email).toLowerCase();
  let filter;
  if (email) {
    filter = { email: new RegExp('^' + escapeRegex(email) + '$', 'i') };
  } else {
    const [first, ...rest] = cleanStr(student.name).split(/\s+/);
    if (!first) return null;
    filter = {
      firstName: new RegExp('^' + escapeRegex(first) + '$', 'i'),
      lastName: new RegExp('^' + escapeRegex(rest.join(' ')) + '$', 'i'),
    };
  }
  return AdmissionModel.findOne(filter).sort({ submittedAt: -1 }).lean();
}

// The form recorded when a student is upgraded: next serial form number for its type,
// personal details from their previous form, and ENROLLED since they already joined.
// Terms and signature are left unset: the student has not signed this form.
async function buildUpgradeAdmission(student, completion, { targetCourse, formType, tenure, fee }) {
  const previous = await findLatestAdmissionFor(student);
  const [first, ...rest] = cleanStr(student.name).split(/\s+/);
  return {
    id: `adm-${Date.now()}-${randomBytes(3).toString('hex')}`,
    formNo: await allocateFormNo(formType),
    formType,
    firstName: previous?.firstName || first || student.name,
    lastName: previous ? previous.lastName || '' : rest.join(' '),
    cellPhone: cleanStr(student.phone, 60) || previous?.cellPhone || '',
    workPhone: previous?.workPhone || '',
    email: cleanStr(student.email) || previous?.email || '',
    aadharNo: previous?.aadharNo || '',
    fatherName: previous?.fatherName || '',
    address: previous?.address || '',
    photoUrl: previous?.photoUrl || '',
    courseOpted: targetCourse,
    tenure,
    fee,
    paymentOption: '',
    agreedToTerms: false,
    signatureName: '',
    submittedAt: new Date().toISOString(),
    status: 'ENROLLED',
    origin: 'UPGRADE',
    studentId: student.id,
    upgradedFrom: completion.course,
  };
}

// Mark one of a student's active courses as completed
app.post('/api/students/:id/completions', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Database unavailable. Nothing was changed.' });
    const course = cleanStr((req.body || {}).course);
    const completedOn = cleanStr((req.body || {}).completedOn, 10) || todayYmd();
    const note = cleanStr((req.body || {}).note, 500);
    if (!course) return res.status(400).json({ error: 'Choose the course to mark as completed.' });
    if (!YMD_RE.test(completedOn)) return res.status(400).json({ error: 'Completion date must be YYYY-MM-DD.' });
    if (completedOn > todayYmd()) return res.status(400).json({ error: 'Completion date cannot be in the future.' });

    const student = await StudentModel.findOne({ id: String(req.params.id) }).lean();
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    const { courses, batches, aligned } = courseLists(student);
    const idx = courses.findIndex((c) => sameCourse(c, course));
    if (idx === -1) return res.status(400).json({ error: `"${course}" is not one of this student's active courses.` });
    if (YMD_RE.test(student.enrolledDate || '') && completedOn < student.enrolledDate) {
      return res.status(400).json({ error: `Completion date is before the student's enrolment date (${student.enrolledDate}).` });
    }

    const completion = {
      id: `cmp-${Date.now()}-${randomBytes(3).toString('hex')}`,
      course: courses[idx],
      batch: aligned ? batches[idx] : batches.length === 1 ? batches[0] : '',
      completedOn,
      completedBy: req.sessionUser.email,
      note,
      upgradeStatus: 'PENDING',
      upgradedTo: '',
      closeReason: '',
      decidedBy: '',
      decidedAt: null,
    };
    const nextCourses = courses.filter((_, i) => i !== idx);
    // Drop the batch with the course when they line up; a single shared batch stays while courses remain
    const nextBatches = aligned ? batches.filter((_, i) => i !== idx) : nextCourses.length > 0 ? batches : [];

    const updated = await saveCourseState(student, nextCourses, nextBatches, [...(student.courseCompletions || []), completion]);
    if (!updated) return res.status(409).json({ error: CONFLICT_MSG });
    res.status(201).json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Decide a pending completion: UPGRADE to a next course, CLOSE as not upgrading,
// or REOPEN a closed one back to pending
app.patch('/api/students/:id/completions/:completionId', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Database unavailable. Nothing was changed.' });
    const body = req.body || {};
    const action = String(body.action || '');
    if (!['UPGRADE', 'CLOSE', 'REOPEN'].includes(action)) return res.status(400).json({ error: 'Unknown action.' });

    const student = await StudentModel.findOne({ id: String(req.params.id) }).lean();
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    const completions = (student.courseCompletions || []).map((c) => ({ ...c }));
    const completion = completions.find((c) => c.id === req.params.completionId);
    if (!completion) return res.status(404).json({ error: 'Completion record not found.' });

    const lists = courseLists(student);
    let { courses, batches } = lists;
    let upgradeAdmission = null;

    if (action === 'UPGRADE') {
      if (completion.upgradeStatus !== 'PENDING') return res.status(409).json({ error: 'This completion has already been decided.' });
      const targetCourse = cleanStr(body.targetCourse);
      const targetBatch = cleanStr(body.batch) || completion.batch;
      if (!targetCourse) return res.status(400).json({ error: 'Choose the course to upgrade to.' });
      if (sameCourse(targetCourse, completion.course)) return res.status(400).json({ error: 'The upgrade course must differ from the completed course.' });
      if (courses.some((c) => sameCourse(c, targetCourse))) return res.status(409).json({ error: `The student is already enrolled in "${targetCourse}".` });
      if (!targetBatch) return res.status(400).json({ error: 'Enter a batch for the new course.' });
      const formType = String(body.formType || '');
      if (formType !== 'DJ' && formType !== 'EMP') return res.status(400).json({ error: 'Choose the form type (DJ or EMP) for the new submission.' });
      ({ courses, batches } = withCourseAdded(lists, targetCourse, targetBatch));
      upgradeAdmission = await buildUpgradeAdmission(student, completion, {
        targetCourse,
        formType,
        tenure: cleanStr(body.tenure),
        fee: cleanStr(body.fee),
      });
      completion.upgradeStatus = 'UPGRADED';
      completion.upgradedTo = targetCourse;
      completion.admissionId = upgradeAdmission.id;
      completion.admissionFormNo = upgradeAdmission.formNo;
      completion.closeReason = '';
    } else if (action === 'CLOSE') {
      if (completion.upgradeStatus !== 'PENDING') return res.status(409).json({ error: 'Only a pending completion can be closed.' });
      const reason = cleanStr(body.reason, 300);
      if (!reason) return res.status(400).json({ error: 'Give a reason for not upgrading.' });
      completion.upgradeStatus = 'NOT_UPGRADING';
      completion.closeReason = reason;
    } else {
      if (completion.upgradeStatus !== 'NOT_UPGRADING') return res.status(409).json({ error: 'Only a completion marked "not upgrading" can be reopened.' });
      completion.upgradeStatus = 'PENDING';
      completion.closeReason = '';
    }
    const reopened = action === 'REOPEN';
    completion.decidedBy = reopened ? '' : req.sessionUser.email;
    completion.decidedAt = reopened ? null : new Date();

    // An upgrade writes two records. The form is created first and removed again if the
    // student update does not go through, so there is never an upgrade without its form
    // or a form for an upgrade that did not happen.
    if (upgradeAdmission) await AdmissionModel.create(upgradeAdmission);
    let updated;
    try {
      updated = await saveCourseState(student, courses, batches, completions);
    } catch (saveErr) {
      if (upgradeAdmission) await AdmissionModel.deleteOne({ id: upgradeAdmission.id });
      throw saveErr;
    }
    if (!updated) {
      if (upgradeAdmission) await AdmissionModel.deleteOne({ id: upgradeAdmission.id });
      return res.status(409).json({ error: CONFLICT_MSG });
    }
    if (upgradeAdmission) broadcastLiveEvent('ADMISSION_CREATED', { ...upgradeAdmission, mongoSaved: true });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Undo a completion marked by mistake: the course goes back to the student's active courses.
// Not allowed once upgraded (the new course would also have to be undone).
app.delete('/api/students/:id/completions/:completionId', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Database unavailable. Nothing was changed.' });
    const student = await StudentModel.findOne({ id: String(req.params.id) }).lean();
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    const completions = student.courseCompletions || [];
    const completion = completions.find((c) => c.id === req.params.completionId);
    if (!completion) return res.status(404).json({ error: 'Completion record not found.' });
    if (completion.upgradeStatus === 'UPGRADED') {
      return res.status(409).json({ error: `Already upgraded to "${completion.upgradedTo}". Remove that course first if the upgrade was a mistake.` });
    }

    const lists = courseLists(student);
    // The same course may have been re-added since (e.g. re-enrolled); then only the record goes
    const { courses, batches } = lists.courses.some((c) => sameCourse(c, completion.course))
      ? lists
      : withCourseAdded(lists, completion.course, completion.batch);
    const updated = await saveCourseState(student, courses, batches, completions.filter((c) => c.id !== completion.id));
    if (!updated) return res.status(409).json({ error: CONFLICT_MSG });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/standardize-student-ids', requireAuth, requireAdmin, async (req, res) => {
  try {
    await syncAndMigrateStudentSequence();
    const students = await StudentModel.find().lean();
    const sorted = students.sort((a, b) => {
      const numA = parseInt((String(a.id || '').match(/^std-(\d+)$/i) || [])[1] || '999999', 10);
      const numB = parseInt((String(b.id || '').match(/^std-(\d+)$/i) || [])[1] || '999999', 10);
      if (numA !== numB) return numA - numB;
      return (a.name || '').localeCompare(b.name || '');
    });
    res.json({ success: true, count: sorted.length, students: sorted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/students/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (mongoose.connection.readyState === 1) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return res.status(400).json({ error: 'Student id is required.' });
      // Match by id only. Matching name or email as well deleted every other student who
      // shared that name or email (siblings, namesakes).
      const result = await StudentModel.deleteOne(buildDeleteQuery(cleanId));
      console.log(`[DELETE] Deleted ${result.deletedCount} student(s) matching id: ${cleanId}`);
      broadcastLiveEvent('STUDENT_DELETED', { id: cleanId });
      return res.json({ success: true, deletedCount: result.deletedCount, id: cleanId });
    }
    broadcastLiveEvent('STUDENT_DELETED', { id });
    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DEVELOPER ISSUES ENDPOINTS ──────────────────────────────────────────────
app.get('/api/issues', requireAuth, async (req, res) => {
  try {
    if (isConnected) {
      // Teachers see only the issues they reported
      const filter = req.sessionUser.role === 'admin' ? {} : { reporterEmail: req.sessionUser.email };
      const issues = await IssueModel.find(filter).sort({ createdAt: -1 }).lean();
      return res.json({ success: true, issues });
    }
    res.json({ success: true, issues: [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── ZOHO MAIL SMTP TRANSPORTER ──────────────────────────────────────────────
let mailTransporter = null;

function getMailTransporter() {
  if (!process.env.SMTP_PASS) {
    dotenv.config();
  }

  const host = process.env.SMTP_HOST || 'smtp.zoho.com';
  const port = Number(process.env.SMTP_PORT) || 465;
  const secure = process.env.SMTP_SECURE !== 'false';
  const user = process.env.SMTP_USER || 'services@soundabode.com';
  const pass = (process.env.SMTP_PASS || '').trim();

  if (!pass) {
    console.warn('[SMTP WARNING] process.env.SMTP_PASS is currently empty on this Render instance.');
    return null;
  }

  if (!mailTransporter) {
    console.log(`[SMTP INIT] Initializing Nodemailer transporter for ${user} via ${host}:${port}`);
    mailTransporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      // Certificates are verified (smtp.zoho.com has a valid one); not verifying them would
      // let anyone on the network path read the SMTP password and every email
      tls: { rejectUnauthorized: true }
    });
  }
  return mailTransporter;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function sendEmail({ to, subject, text, html, replyTo }) {
  const transporter = getMailTransporter();
  const fromEmail = process.env.SMTP_FROM_EMAIL || 'services@soundabode.com';
  const fromName = process.env.SMTP_FROM_NAME || 'Soundabode Studios';

  if (!transporter) {
    console.warn(`[SMTP NOTICE] Email to ${to} queued/logged locally. (Set SMTP_PASS in server/.env to enable live Zoho Mail sending)`);
    return { success: false, mode: 'local_logged', reason: 'SMTP_PASS not set in environment' };
  }

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to,
      subject,
      text,
      html: html || text,
      replyTo: replyTo || fromEmail,
    });
    console.log(`[SMTP SUCCESS] Sent email to ${to} [MessageID: ${info.messageId}]`);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    console.error(`[SMTP ERROR] Failed sending to ${to}:`, err.message);
    return { success: false, error: err.message };
  }
}

const DEVELOPER_TARGET_EMAIL = process.env.DEVELOPER_TARGET_EMAIL || 'devangdhakate22@gmail.com';
const DEVELOPER_SENDER_EMAIL = process.env.SMTP_FROM_EMAIL || 'services@soundabode.com';

app.post('/api/issues', requireAuth, async (req, res) => {
  try {
    const { title, description, category, priority, systemInfo, id } = req.body || {};
    if (!title || !description) {
      return res.status(400).json({ error: 'Title and description are required.' });
    }

    const issueId = cleanStr(id, 80) || `issue_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const user = req.sessionUser || {};

    const issueData = {
      id: issueId,
      title: String(title).trim(),
      description: String(description).trim(),
      category: cleanStr(category, 100) || 'Bug / Technical Issue',
      priority: cleanStr(priority, 30) || 'Medium',
      // Always the logged-in user, so a report cannot be filed under someone else's name
      reporterEmail: user.email || '',
      reporterName: user.name || '',
      reporterRole: user.role || '',
      systemInfo: systemInfo || {},
      status: 'OPEN',
      createdAt: new Date().toISOString()
    };

    console.log(`[DEVELOPER ISSUE DISPATCH] Target: ${DEVELOPER_TARGET_EMAIL} | From: ${DEVELOPER_SENDER_EMAIL} | Issue: "${issueData.title}" by ${issueData.reporterName} (${issueData.reporterEmail})`);

    // Dispatch automated email via Zoho Mail SMTP safely
    let emailResult = { success: false, reason: 'Not executed' };
    try {
      const emailSubject = `[CMS Issue Report] [${issueData.priority}] ${issueData.title}`;
      const emailHtml = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #121316; color: #ffffff; padding: 20px; border-radius: 10px;">
          <h2 style="color: #ef4444; border-bottom: 1px solid #333; padding-bottom: 10px;">Soundabode CMS Issue Report</h2>
          <p><strong>Title:</strong> ${escapeHtml(issueData.title)}</p>
          <p><strong>Category:</strong> ${escapeHtml(issueData.category)}</p>
          <p><strong>Priority:</strong> <span style="background: #ef4444; color: #fff; padding: 3px 8px; border-radius: 4px; font-weight: bold;">${escapeHtml(issueData.priority)}</span></p>
          <p><strong>Reporter:</strong> ${escapeHtml(issueData.reporterName)} (${escapeHtml(issueData.reporterEmail)}) — <em>Role: ${escapeHtml(issueData.reporterRole)}</em></p>
          <hr style="border-color: #333;" />
          <h3 style="color: #cbd5e1;">Issue Details:</h3>
          <div style="background: #191b1f; padding: 12px; border-radius: 6px; white-space: pre-wrap; color: #f1f5f9;">${escapeHtml(issueData.description)}</div>
          <h3 style="color: #cbd5e1; margin-top: 15px;">System Diagnostics:</h3>
          <div style="background: #191b1f; padding: 10px; border-radius: 6px; font-family: monospace; font-size: 12px; color: #94a3b8;">
            Active Tab: ${escapeHtml(issueData.systemInfo?.activeTab || 'N/A')}<br />
            Browser: ${escapeHtml(issueData.systemInfo?.userAgent || 'N/A')}<br />
            Screen: ${escapeHtml(issueData.systemInfo?.screenResolution || 'N/A')}<br />
            Timestamp: ${escapeHtml(issueData.systemInfo?.timestamp || new Date().toISOString())}
          </div>
        </div>
      `;

      emailResult = await sendEmail({
        to: DEVELOPER_TARGET_EMAIL,
        subject: emailSubject,
        text: issueData.description,
        html: emailHtml,
        replyTo: issueData.reporterEmail || undefined,
      });
    } catch (emailErr) {
      console.error('[DEVELOPER ISSUE EMAIL ERROR]', emailErr.message);
      emailResult = { success: false, error: emailErr.message };
    }

    let savedIssue = issueData;
    if (isConnected) {
      try {
        savedIssue = await IssueModel.create(issueData);
        console.log(`[DEVELOPER ISSUE] Saved MongoDB issue record ${savedIssue.id}`);
      } catch (dbErr) {
        console.error('[DEVELOPER ISSUE DB SAVE ERROR]', dbErr.message);
      }
    }

    return res.json({
      success: true,
      issue: savedIssue,
      sentTo: DEVELOPER_TARGET_EMAIL,
      sentFrom: DEVELOPER_SENDER_EMAIL,
      emailStatus: emailResult
    });
  } catch (err) {
    console.error('[DEVELOPER ISSUE SERVER ERROR]', err);
    res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
});

// ─── STUDENT EMAIL REMINDERS ENDPOINT ──────────────────────────────────────
app.post('/api/students/send-reminder', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { studentEmail, studentName, subject, message, reminderType, courseName } = req.body || {};
    if (!studentEmail || !subject || !message) {
      return res.status(400).json({ error: 'Student email, subject, and message are required.' });
    }
    // Exactly one plain address (no lists, display names or line breaks) and plain-text fields
    if (typeof studentEmail !== 'string' || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(studentEmail.trim())) {
      return res.status(400).json({ error: 'Enter one valid student email address.' });
    }
    if (typeof subject !== 'string' || typeof message !== 'string' || /[\r\n]/.test(subject)) {
      return res.status(400).json({ error: 'Subject and message must be plain text (subject on one line).' });
    }

    const typeTitle = reminderType === 'FEE_PAYMENT' ? 'Fee Payment Reminder'
      : reminderType === 'ATTENDANCE' ? 'Class Attendance Notice'
      : reminderType === 'CLASS_SCHEDULE' ? 'Class Schedule Update'
      : 'Studio Announcement';

    const htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #08090a; color: #ffffff; padding: 24px; border-radius: 12px; border: 1px solid #222;">
        <div style="text-align: center; margin-bottom: 20px;">
          <h2 style="color: #e11d48; margin: 0; font-size: 24px; letter-spacing: 1px;">SOUNDABODE STUDIOS</h2>
          <p style="color: #94a3b8; font-size: 13px; margin-top: 4px;">${escapeHtml(typeTitle)}</p>
        </div>

        <p style="font-size: 15px; color: #f1f5f9;">Dear <strong>${escapeHtml(studentName || 'Student')}</strong>,</p>

        <div style="background: #121316; border-left: 4px solid #e11d48; padding: 16px; margin: 16px 0; border-radius: 4px; color: #e2e8f0; line-height: 1.6; white-space: pre-wrap;">${escapeHtml(message)}</div>

        ${courseName ? `<p style="font-size: 13px; color: #94a3b8;"><strong>Course:</strong> ${escapeHtml(courseName)}</p>` : ''}

        <hr style="border-color: #222; margin: 24px 0;" />
        <div style="font-size: 12px; color: #64748b; text-align: center; line-height: 1.5;">
          <strong>Soundabode Studios & Academy</strong><br />
          Shop 218, Vision 9 Mall, Pimple Saudagar, Pune – 411017<br />
          Phone: +91 9975016189 | Email: <a href="mailto:services@soundabode.com" style="color: #e11d48;">services@soundabode.com</a>
        </div>
      </div>
    `;

    const emailResult = await sendEmail({
      to: String(studentEmail).trim(),
      subject: String(subject).trim(),
      text: String(message),
      html: htmlBody,
    });

    console.log(`[STUDENT REMINDER] Sent ${reminderType || 'GENERAL'} reminder to ${studentEmail} by ${req.sessionUser?.name || 'Admin'}`);
    return res.json({
      success: true,
      message: `Reminder email dispatched to ${studentEmail}`,
      emailResult,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/issues/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, developerNotes } = req.body || {};

    if (isConnected) {
      const updated = await IssueModel.findOneAndUpdate(
        { $or: [{ id }, { _id: mongoose.Types.ObjectId.isValid(id) ? id : null }] },
        { $set: { ...(status ? { status } : {}), ...(developerNotes !== undefined ? { developerNotes } : {}), updatedAt: new Date().toISOString() } },
        { new: true }
      );
      return res.json({ success: true, issue: updated });
    }
    res.json({ success: true, id, status, developerNotes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── AUTOMATED SERVER SNAPSHOTS & BACKUP MANAGEMENT ───────────────────────────
async function createDatabaseSnapshot(label = 'auto') {
  if (mongoose.connection.readyState !== 1) return null;
  try {
    const [attendances, students, admissions, inquiries, fees, posts, issues] = await Promise.all([
      AttendanceRecordModel.find({}),
      StudentModel.find({}),
      AdmissionModel.find({}),
      InquiryModel.find({}),
      FeeReceiptModel.find({}),
      BlogPostModel.find({}),
      IssueModel.find({}),
    ]);

    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const timestamp = now.getTime();
    const filename = `soundabode_backup_${dateStr}_${label}_${timestamp}.json`;
    const filePath = path.join(BACKUPS_DIR, filename);

    const snapshot = {
      exportedAt: now.toISOString(),
      label,
      counts: {
        attendanceRecords: attendances.length,
        students: students.length,
        admissions: admissions.length,
        inquiries: inquiries.length,
        feeReceipts: fees.length,
        blogPosts: posts.length,
        developerIssues: issues.length,
      },
      data: {
        attendanceRecords: attendances,
        students,
        admissions,
        inquiries,
        feeReceipts: fees,
        blogPosts: posts,
        developerIssues: issues,
      },
    };

    fs.writeFileSync(filePath, JSON.stringify(snapshot, null, 2), 'utf8');
    console.log(`[BACKUP] Created snapshot (${attendances.length} attendance records): ${filename}`);

    // Prune old snapshots if more than 60 stored
    try {
      const files = fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json'));
      if (files.length > 60) {
        files.sort();
        while (files.length > 60) {
          const toDelete = files.shift();
          fs.unlinkSync(path.join(BACKUPS_DIR, toDelete));
        }
      }
    } catch {}

    return { filename, counts: snapshot.counts, exportedAt: snapshot.exportedAt };
  } catch (err) {
    console.error('[BACKUP ERROR] Failed creating snapshot:', err.message);
    return null;
  }
}

// Scheduled rolling daily backup
setInterval(() => {
  createDatabaseSnapshot('daily');
}, 24 * 60 * 60 * 1000);

app.get('/api/admin/backups', requireAuth, requireAdmin, async (req, res) => {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) {
      return res.json([]);
    }
    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const filePath = path.join(BACKUPS_DIR, f);
        const stats = fs.statSync(filePath);
        return {
          filename: f,
          sizeBytes: stats.size,
          createdAt: stats.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/backups/generate', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await createDatabaseSnapshot('manual');
    if (!result) {
      return res.status(500).json({ error: 'Failed to create database snapshot.' });
    }
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/backups/download/:filename', requireAuth, requireAdmin, (req, res) => {
  try {
    const { filename } = req.params;
    const safeName = path.basename(filename);
    const filePath = path.join(BACKUPS_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Backup file not found.' });
    }
    res.download(filePath, safeName);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/backups/restore/:filename', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { filename } = req.params;
    const safeName = path.basename(filename);
    const filePath = path.join(BACKUPS_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Backup file not found.' });
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    const snapshot = JSON.parse(raw);
    const data = snapshot.data || snapshot;

    // Snapshot rows carry Mongo's own _id/__v. Writing those back fails whenever the record was
    // recreated since (different _id), which used to abort the restore halfway. Records are
    // matched by their app id instead, and one bad row is counted and skipped, not fatal.
    const withoutMongoKeys = (doc) => {
      const { _id, __v, ...rest } = doc;
      return stripMongoOperators(rest);
    };
    const failures = [];

    let restoredAttendance = 0;
    if (Array.isArray(data.attendanceRecords) && isConnected) {
      for (const rec of data.attendanceRecords) {
        if (!rec || !rec.id || !rec.studentId || !rec.date) continue;
        try {
          await AttendanceRecordModel.findOneAndUpdate(
            { id: String(rec.id) },
            { $set: withoutMongoKeys(rec) },
            { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
          );
          restoredAttendance++;
        } catch (rowErr) {
          failures.push({ type: 'attendance', id: rec.id, error: rowErr.message });
        }
      }
      broadcastLiveEvent('ATTENDANCE_SAVED', {});
    }

    let restoredStudents = 0;
    if (Array.isArray(data.students) && isConnected) {
      for (const st of data.students) {
        if (!st || !st.id || !st.name) continue;
        try {
          await StudentModel.findOneAndUpdate(
            { id: String(st.id) },
            { $set: withoutMongoKeys(st) },
            { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
          );
          restoredStudents++;
        } catch (rowErr) {
          failures.push({ type: 'student', id: st.id, error: rowErr.message });
        }
      }
    }

    console.log(`[BACKUP RESTORE] Restored ${restoredAttendance} attendance records and ${restoredStudents} students from ${safeName} (${failures.length} failed)`);
    res.json({
      success: failures.length === 0,
      restoredAttendance,
      restoredStudents,
      failed: failures.length,
      failures: failures.slice(0, 20),
      filename: safeName,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Server Startup & Dashboard ────────────────────────────────────────────────
function printStartupDashboard(port) {
  const sheetsUrl = (process.env.GOOGLE_SHEETS_URL || process.env.VITE_GOOGLE_SHEETS_URL || '').trim();
  const sheetsConfigured = Boolean(sheetsUrl && sheetsUrl.startsWith('https://script.google.com/macros/s/'));
  const mongoConfigured = Boolean(process.env.MONGODB_URI);

  const adminPassSet = Boolean(process.env.ADMIN_PASSCODE);
  const ashuPassSet = Boolean(process.env.ASHU_PASSCODE);
  const vaibhavPassSet = Boolean(process.env.VAIBHAV_PASSCODE);
  const vrishanPassSet = Boolean(process.env.VRISHAN_PASSCODE);

  console.log('\n' + '='.repeat(80));
  console.log('               SOUNDABODE BACKEND API - CONNECTED MODULES MATRIX             ');
  console.log('='.repeat(80));

  console.log('\n[SERVER & ENVIRONMENT]');
  console.log(`  Production Domain: https://soundabode.com`);
  console.log(`  Local Server URL : http://localhost:${port}`);
  console.log(`  Health Endpoint  : http://localhost:${port}/api/health`);
  console.log(`  Environment      : ${process.env.NODE_ENV || 'development'}`);
  console.log(`  Node.js Version  : ${process.version}`);
  console.log(`  Process ID (PID) : ${process.pid}`);

  console.log('\n[SECURITY & CONFIGURATION]');
  console.log(`  Helmet Headers   : ${helmet ? '[OK] Active (Security Headers & CSP Enabled)' : '[WARN] Disabled (helmet not installed)'}`);
  console.log(`  Security Headers : [OK] Active (nosniff, DENY, HSTS, Permissions-Policy, Referrer-Policy)`);
  console.log(`  Auth Rate Limit  : ${rateLimit ? '[OK] Active (10 attempts / 15 min)' : '[WARN] Disabled (express-rate-limit not installed)'}`);
  console.log(`  CORS Origins     : ${ALLOWED_ORIGINS.join(', ')}`);
  console.log(`  MongoDB Atlas    : ${mongoConfigured ? '[OK] URI Configured' : '[ERROR] MONGODB_URI Missing'}`);
  console.log(`  Google Sheets    : ${sheetsConfigured ? '[OK] Connected Webhook Target' : '[WARN] Not Configured or Invalid URL'}`);

  console.log('\n[PRESET USER ACCOUNTS & AUTHENTICATION]');
  console.log(`  1. abhinav@soundabode.com [Role: admin]   Passcode ENV: ${adminPassSet ? '[OK] ADMIN_PASSCODE set' : '[WARN] Default / Missing'}`);
  console.log(`  2. ashu@soundabode.com    [Role: teacher] Passcode ENV: ${ashuPassSet ? '[OK] ASHU_PASSCODE set' : '[WARN] Default / Missing'}`);
  console.log(`  3. vaibhav@soundabode.com [Role: teacher] Passcode ENV: ${vaibhavPassSet ? '[OK] VAIBHAV_PASSCODE set' : '[WARN] Default / Missing'}`);
  console.log(`  4. vrishan@soundabode.com [Role: teacher] Passcode ENV: ${vrishanPassSet ? '[OK] VRISHAN_PASSCODE set' : '[WARN] Default / Missing'}`);

  console.log('\n[DATABASE SCHEMAS & MONGOOSE MODELS]');
  console.log('  1. Inquiry          -> Model: Inquiry          (Leads, Contact & Pop-up Inquiries)');
  console.log('  2. BlogPost         -> Model: BlogPost         (CMS News Articles & Guides)');
  console.log('  3. Student          -> Model: Student          (Enrolled Students Roster)');
  console.log('  4. Admission        -> Model: Admission        (DJ & EMP Admission Applications)');
  console.log('  5. AttendanceRecord -> Model: AttendanceRecord (Class Attendance Sheet Logs)');

  console.log('\n[CONNECTED API ENDPOINTS]');
  console.log('  --- AUTHENTICATION ---');
  console.log('  POST   /api/auth/login              [PUBLIC] -> User Login & Session Token Dispatch');
  console.log('  POST   /api/auth/change-passcode    [ADMIN]  -> Update Admin Runtime Passcode');
  console.log('');
  console.log('  --- SYSTEM DIAGNOSTICS ---');
  console.log('  GET    /api/health                  [PUBLIC] -> Check Server & MongoDB Connection Status');
  console.log('  DELETE /api/clear-all-data          [ADMIN]  -> Purge All MongoDB Collections');
  console.log('');
  console.log('  --- LEAD INQUIRIES ---');
  console.log('  GET    /api/inquiries               [AUTH]   -> Fetch All Lead Inquiries');
  console.log('  POST   /api/inquiries               [PUBLIC] -> Submit Contact / Pop-Up Lead');
  console.log('  PATCH  /api/inquiries/:id           [AUTH]   -> Update Lead Status & Notes');
  console.log('  DELETE /api/inquiries/:id           [AUTH]   -> Delete Single Lead Record');
  console.log('');
  console.log('  --- ADMISSION APPLICATIONS ---');
  console.log('  GET    /api/admissions              [AUTH]   -> Fetch All Admission Applications');
  console.log('  POST   /api/admissions              [PUBLIC] -> Submit Official DJ/EMP Admission Form');
  console.log('  PATCH  /api/admissions/:id          [AUTH]   -> Update Application & Auto-Enroll Student');
  console.log('  DELETE /api/admissions/:id          [AUTH]   -> Delete Admission Record');
  console.log('');
  console.log('  --- ATTENDANCE SYSTEM ---');
  console.log('  GET    /api/attendance              [AUTH]   -> Fetch Attendance Sheet Records');
  console.log('  POST   /api/attendance              [PUBLIC] -> Mark/Sync Attendance Record');
  console.log('  DELETE /api/attendance              [ADMIN]  -> Purge All Attendance Sheet Records');
  console.log('  DELETE /api/attendance/:id          [AUTH]   -> Delete Single Attendance Record');
  console.log('');
  console.log('  --- CMS & BLOG POSTS ---');
  console.log('  GET    /api/posts                   [PUBLIC] -> Fetch Published Blog Articles');
  console.log('  POST   /api/posts                   [AUTH]   -> Create or Update Blog Article');
  console.log('  DELETE /api/posts/:id               [AUTH]   -> Delete Blog Article');
  console.log('');
  console.log('  --- STUDENT MANAGEMENT ---');
  console.log('  GET    /api/students                [AUTH]   -> Fetch Enrolled Students List');
  console.log('  POST   /api/students                [AUTH]   -> Create or Update Student Record');
  console.log('  DELETE /api/students/:id            [AUTH]   -> Delete Student Record');
  console.log('');
  console.log('  --- GOOGLE SHEETS WEBHOOK INTEGRATIONS ---');
  console.log('  GET    /api/test-google-sheets      [PUBLIC] -> Test Lead Forwarding to Google Sheets');
  console.log('  GET    /api/test-attendance-sheets  [PUBLIC] -> Test Attendance Forwarding to Google Sheets');
  console.log('='.repeat(80) + '\n');
}

function startServer(portToUse) {
  const host = process.env.HOST || '0.0.0.0';
  const server = app.listen(portToUse, host, () => {
    printStartupDashboard(portToUse);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[WARN] Port ${portToUse} is in use. Trying port ${portToUse + 1}...`);
      startServer(portToUse + 1);
    } else {
      console.error('[ERROR] Server error:', err);
    }
  });
}

startServer(PORT);
