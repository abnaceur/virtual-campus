// Separate meeting administrator identity; never grants Campus Admin Space access.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const equal = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const derive = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
function provision(filename, email, password) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 256) {
    throw new Error('Provide a valid email and a password of 12–256 characters');
  }
  const salt = crypto.randomBytes(32).toString('hex');
  const record = { email: email.toLowerCase(), salt, hash: derive(password, salt), sessionKey: crypto.randomBytes(48).toString('hex') };
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filename + '.tmp', JSON.stringify(record), { mode: 0o600 });
  fs.renameSync(filename + '.tmp', filename);
}

function createApp({ credentialFile, signingSecret, origin = 'https://meet.1122.academy', now = Date.now }) {
  if (!signingSecret || signingSecret.length < 32) throw new Error('A Jitsi signing secret is required');
  const app = express();
  const attempts = new Map();
  const cookieName = '__Host-meet-admin';
  const sign = (value, key) => crypto.createHmac('sha256', key).update(value).digest('base64url');
  const credentials = () => JSON.parse(fs.readFileSync(credentialFile, 'utf8'));
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.locals.nonce = crypto.randomBytes(24).toString('base64');
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Keep same-origin form Origin headers; no-referrer makes Chromium send "null".
  app.use(helmet({ referrerPolicy: { policy: 'same-origin' }, contentSecurityPolicy: {
    directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", (req, res) => `'nonce-${res.locals.nonce}'`],
      styleSrc: ["'self'", "'unsafe-inline'"], frameSrc: ["'self'"], frameAncestors: ["'none'"], formAction: ["'self'"] }
  } }));
  app.use(express.urlencoded({ extended: false, limit: '4kb' }));
  app.use((req, res, next) => {
    if (req.method === 'POST' && !req.path.startsWith('/internal/meet/') && req.get('origin') !== origin) return res.status(403).send('Invalid form origin');
    next();
  });
  function page(res, title, body, status = 200) {
    res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · 1122 Meet</title><link rel="icon" href="/_meet/assets/favicon.png"><link rel="stylesheet" href="/_meet/assets/meet.css"></head><body><div class="brand"><a href="https://campus.1122.academy"><img src="/_meet/assets/1122-meet-logo.png" alt="1122 meet"></a><span>Virtual Campus · Meet, connect, belong</span></div>${body}</body></html>`);
  }
  function authenticated(req) {
    try {
      const record = credentials();
      const raw = (req.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
      if (!raw) return false;
      const [payload, signature, extra] = raw.split('.');
      if (extra || !signature || !equal(sign(payload, record.sessionKey), signature)) return false;
      const value = JSON.parse(Buffer.from(payload, 'base64url').toString());
      return value.email === record.email && value.expires > now() ? record : false;
    } catch { return false; }
  }
  function requireAdmin(req, res, next) {
    const record = authenticated(req);
    if (!record) return res.redirect('/');
    req.meetAdmin = record;
    next();
  }
  function limited(key, max) {
    const time = now();
    for (const [k, v] of attempts) if (v.until <= time) attempts.delete(k);
    const value = attempts.get(key) || { count: 0, until: time + 15 * 60 * 1000 };
    attempts.set(key, value);
    return ++value.count > max;
  }
  app.use('/_meet/assets', express.static(path.join(__dirname, 'public')));
  app.get('/health', (req, res) => res.send('ok'));
  app.get('/', (req, res) => {
    if (authenticated(req)) return res.redirect('/_meet/');
    page(res, 'Admin sign in', `<main><p class="eyebrow">MEETING ADMINISTRATION</p><h1>Welcome back</h1><p>Sign in as a meeting administrator to start a meeting. Campus members can start group meetings inside Virtual Campus.</p><form action="/_meet/login" method="post"><label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label><button>Sign in</button></form><p><a href="https://campus.1122.academy">Open Virtual Campus</a></p></main>`);
  });
  app.post('/_meet/login', (req, res) => {
    // Global cap also bounds the map and scrypt work when attackers rotate source IPs.
    if (limited('global', 50) || limited('ip:' + req.ip, 10)) {
      res.set('Retry-After', '900');
      return res.status(429).send('Too many attempts. Try again in 15 minutes.');
    }
    let record;
    try { record = credentials(); } catch { return res.status(503).send('Meeting administrator has not been configured.'); }
    const password = String(req.body.password || '');
    const hash = derive(password, record.salt);
    if (String(req.body.email || '').toLowerCase() !== record.email || !equal(hash, record.hash)) {
      return page(res, 'Sign in failed', '<main><h1>Sign in failed</h1><p>Invalid email or password.</p><a href="/">Try again</a></main>', 401);
    }
    const payload = Buffer.from(JSON.stringify({ email: record.email, expires: now() + 8 * 60 * 60 * 1000 })).toString('base64url');
    res.cookie(cookieName, payload + '.' + sign(payload, record.sessionKey), { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 8 * 60 * 60 * 1000 });
    res.redirect('/_meet/');
  });
  app.post('/_meet/logout', (req, res) => {
    const record = authenticated(req);
    if (record) {
      record.sessionKey = crypto.randomBytes(48).toString('hex');
      fs.writeFileSync(credentialFile + '.tmp', JSON.stringify(record), { mode: 0o600 });
      fs.renameSync(credentialFile + '.tmp', credentialFile);
    }
    res.clearCookie(cookieName, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
    res.redirect('/');
  });
  require('./meet-rooms').installRooms(app, {credentialFile, signingSecret, origin, now, page, requireAdmin, limited});
  return app;
}

if (require.main === module) {
  const credentialFile = process.env.MEET_ADMIN_FILE || '/data/admin.json';
  if (process.argv.includes('--set-admin')) {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { input += chunk; });
    process.stdin.on('end', () => {
      try {
        const { email, password } = JSON.parse(input);
        provision(credentialFile, email, password);
        console.log('Meeting administrator saved; previous sessions invalidated.');
      } catch { console.error('Could not provision meeting administrator.'); process.exitCode = 1; }
    });
  } else {
    createApp({ credentialFile, signingSecret: process.env.SECRET_JITSI_KEY }).listen(3004, '0.0.0.0');
  }
}
module.exports = { createApp, provision };
