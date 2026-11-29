// College mail sign-up service.
// Zero dependencies (Node 22+). Creates Stalwart accounts through its JMAP
// management API, but only for people whose college ID is on the allow list.
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const env = (name, fallback) => {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback === undefined) throw new Error(`Missing environment variable ${name}`);
    return fallback;
  }
  return v;
};

const CONFIG = {
  port: Number(env('PORT', '3000')),
  stalwartUrl: env('STALWART_URL', 'http://stalwart:8080').replace(/\/$/, ''),
  // "user@domain:password" of a Stalwart administrator.
  adminCredentials: env('STALWART_ADMIN_CREDENTIALS'),
  domain: env('MAIL_DOMAIN'),
  collegeName: env('COLLEGE_NAME', 'College'),
  webmailUrl: env('WEBMAIL_URL', '/'),
  dataDir: env('DATA_DIR', '/data'),
  minPasswordLength: Number(env('MIN_PASSWORD_LENGTH', '10')),
  quotaBytes: Number(env('QUOTA_MB', '2048')) * 1024 * 1024,
  // "id" = must have an unused college ID from allowed-ids.txt
  // "code" = must know SIGNUP_CODE
  // "both" = both of the above
  mode: env('SIGNUP_MODE', 'id'),
  signupCode: env('SIGNUP_CODE', ''),
  basePath: env('BASE_PATH', '/signup').replace(/\/$/, ''),
};

if (!['id', 'code', 'both'].includes(CONFIG.mode)) {
  throw new Error('SIGNUP_MODE must be id, code or both');
}
if (CONFIG.mode !== 'id' && !CONFIG.signupCode) {
  throw new Error('SIGNUP_MODE uses a code but SIGNUP_CODE is empty');
}

const ALLOWED_IDS_FILE = path.join(CONFIG.dataDir, 'allowed-ids.txt');
const USED_IDS_FILE = path.join(CONFIG.dataDir, 'used-ids.json');
const RESERVED = new Set([
  'admin', 'administrator', 'postmaster', 'abuse', 'hostmaster', 'webmaster',
  'root', 'security', 'noreply', 'no-reply', 'mailer-daemon', 'support', 'info',
  'contact', 'help', 'office', 'principal', 'registrar', 'accounts', 'it',
]);

// ---------- College ID allow list ----------

const normId = (id) => String(id || '').trim().toUpperCase();

function loadAllowedIds() {
  try {
    return new Set(
      fs.readFileSync(ALLOWED_IDS_FILE, 'utf8')
        .split(/\r?\n/)
        .map((l) => normId(l.split(/[,#]/)[0]))
        .filter(Boolean),
    );
  } catch (e) {
    if (e.code === 'ENOENT') return new Set();
    throw e;
  }
}

function loadUsedIds() {
  try {
    return JSON.parse(fs.readFileSync(USED_IDS_FILE, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

function saveUsedIds(used) {
  const tmp = `${USED_IDS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(used, null, 2));
  fs.renameSync(tmp, USED_IDS_FILE);
}

// ---------- Stalwart JMAP management API ----------

function authHeader() {
  return `Basic ${Buffer.from(CONFIG.adminCredentials).toString('base64')}`;
}

let session = null;
async function getSession() {
  if (session) return session;
  const res = await fetch(`${CONFIG.stalwartUrl}/jmap/session`, {
    headers: { Authorization: authHeader() },
  });
  if (!res.ok) throw new Error(`JMAP session failed: HTTP ${res.status}`);
  const s = await res.json();
  const accountId = s.primaryAccounts?.['urn:stalwart:jmap']
    ?? s.primaryAccounts?.['urn:ietf:params:jmap:core']
    ?? Object.keys(s.accounts || {})[0];
  if (!accountId) throw new Error('JMAP session has no account id');
  session = { accountId };
  return session;
}

async function jmap(methodCalls) {
  const { accountId } = await getSession();
  const res = await fetch(`${CONFIG.stalwartUrl}/jmap/`, {
    method: 'POST',
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'],
      methodCalls: methodCalls.map(([name, args, tag]) => [name, { accountId, ...args }, tag]),
    }),
  });
  if (!res.ok) throw new Error(`JMAP request failed: HTTP ${res.status} ${await res.text()}`);
  const body = await res.json();
  for (const [name, args] of body.methodResponses) {
    if (name === 'error') throw new Error(`JMAP error: ${JSON.stringify(args)}`);
  }
  return body.methodResponses;
}

let domainId = null;
async function getDomainId() {
  if (domainId) return domainId;
  const [[, res]] = await jmap([['x:Domain/get', { ids: null, properties: ['name'] }, 'd']]);
  const found = (res.list || []).find((d) => d.name?.toLowerCase() === CONFIG.domain.toLowerCase());
  if (!found) throw new Error(`Domain ${CONFIG.domain} is not set up in Stalwart`);
  domainId = found.id;
  return domainId;
}

async function createAccount({ username, fullName, password }) {
  const did = await getDomainId();
  const [[, res]] = await jmap([[
    'x:Account/set',
    {
      create: {
        new: {
          '@type': 'User',
          name: username,
          domainId: did,
          description: fullName,
          credentials: { 0: { '@type': 'Password', secret: password } },
          ...(CONFIG.quotaBytes > 0 ? { quotas: { maxDiskQuota: CONFIG.quotaBytes } } : {}),
        },
      },
    },
    'c',
  ]]);
  if (res.created?.new) return res.created.new.id;
  const err = res.notCreated?.new;
  const text = JSON.stringify(err || res);
  if (/primaryKeyViolation|alreadyExists|already exists/i.test(text)) {
    const e = new Error('taken');
    e.userMessage = 'That username is already taken. Please choose another.';
    throw e;
  }
  if (/password|secret/i.test(text)) {
    const e = new Error(text);
    e.userMessage = 'The server rejected that password as too weak. Please choose a stronger one.';
    throw e;
  }
  throw new Error(`Account not created: ${text}`);
}

// ---------- Validation ----------

const USERNAME_RE = /^[a-z0-9](?:[a-z0-9._-]{1,30}[a-z0-9])?$/;

function validate(form) {
  const errors = [];
  const username = String(form.username || '').trim().toLowerCase();
  const fullName = String(form.fullName || '').trim().replace(/\s+/g, ' ');
  const password = String(form.password || '');
  const collegeId = normId(form.collegeId);

  if (fullName.length < 2 || fullName.length > 80) errors.push('Enter your full name.');
  if (!USERNAME_RE.test(username) || /[._-]{2}/.test(username)) {
    errors.push('Username must be 3 to 32 characters: lowercase letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.');
  } else if (RESERVED.has(username)) {
    errors.push('That username is reserved. Please choose another.');
  }
  if (password.length < CONFIG.minPasswordLength) {
    errors.push(`Password must be at least ${CONFIG.minPasswordLength} characters.`);
  } else if (password.toLowerCase().includes(username) || new Set(password).size < 5) {
    errors.push('Password is too easy to guess.');
  }
  if (password !== String(form.confirm || '')) errors.push('Passwords do not match.');

  if (CONFIG.mode === 'id' || CONFIG.mode === 'both') {
    if (!collegeId) errors.push('Enter your college ID.');
  }
  if (CONFIG.mode === 'code' || CONFIG.mode === 'both') {
    const code = String(form.code || '');
    const a = Buffer.from(code);
    const b = Buffer.from(CONFIG.signupCode);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) errors.push('The sign-up code is not correct.');
  }
  return { errors, username, fullName, password, collegeId };
}

// ---------- Rate limiting (per IP, in memory) ----------
// Only failed ID/code checks count, so a whole campus behind one shared IP
// can still sign up, while guessing IDs or codes is slowed down.

const FAIL_LIMIT = Number(env('FAILED_ATTEMPTS_PER_15_MIN', '30'));
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map();
const recentFailures = (ip) => (failures.get(ip) || []).filter((t) => Date.now() - t < WINDOW_MS);
const rateLimited = (ip) => recentFailures(ip).length >= FAIL_LIMIT;
const recordFailure = (ip) => failures.set(ip, [...recentFailures(ip), Date.now()]);
setInterval(() => {
  for (const ip of failures.keys()) if (!recentFailures(ip).length) failures.delete(ip);
}, 5 * 60 * 1000).unref();

// ---------- HTML ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function page(title, body) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#f4f6fb;--card:#fff;--text:#1d2433;--muted:#5b6475;--accent:#1a5fd0;--err:#b3261e;--ok:#1e7d3a;--line:#d8dde8}
@media (prefers-color-scheme:dark){:root{--bg:#11151d;--card:#1a202b;--text:#e7eaf0;--muted:#9aa3b5;--accent:#6ea2ff;--err:#ff8a80;--ok:#7bd88f;--line:#2c3443}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:440px;margin:48px auto;padding:0 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:1.4rem;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 20px}
label{display:block;font-weight:600;margin:14px 0 4px;font-size:.92rem}
input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
input:focus{outline:2px solid var(--accent);outline-offset:1px}
.addr{display:flex;align-items:center;gap:6px}.addr input{flex:1}.addr span{color:var(--muted);white-space:nowrap}
.hint{color:var(--muted);font-size:.85rem;margin-top:4px}
button{margin-top:22px;width:100%;padding:12px;border:0;border-radius:8px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
.errors{border:1px solid var(--err);color:var(--err);border-radius:8px;padding:10px 14px;margin-bottom:8px}
.errors ul{margin:0;padding-left:18px}
.ok{color:var(--ok);font-weight:600}a{color:var(--accent)}
table{width:100%;border-collapse:collapse;font-size:.9rem;margin-top:12px}td{padding:6px 0;border-top:1px solid var(--line)}td:first-child{color:var(--muted);width:45%}
</style></head><body><main><div class="card">${body}</div></main></body></html>`;
}

function formPage({ errors = [], values = {}, csrf }) {
  const needId = CONFIG.mode === 'id' || CONFIG.mode === 'both';
  const needCode = CONFIG.mode === 'code' || CONFIG.mode === 'both';
  return page(`Create your ${CONFIG.collegeName} email`, `
<h1>Create your ${esc(CONFIG.collegeName)} email</h1>
<p class="sub">For ${esc(CONFIG.collegeName)} students and staff only.</p>
${errors.length ? `<div class="errors" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
<form method="post" action="${esc(CONFIG.basePath)}/" autocomplete="off">
<input type="hidden" name="csrf" value="${esc(csrf)}">
<label for="fullName">Full name</label>
<input id="fullName" name="fullName" required maxlength="80" value="${esc(values.fullName)}">
${needId ? `<label for="collegeId">College ID</label>
<input id="collegeId" name="collegeId" required maxlength="40" value="${esc(values.collegeId)}">
<div class="hint">Your student or staff ID number. Each ID can create one address.</div>` : ''}
${needCode ? `<label for="code">Sign-up code</label>
<input id="code" name="code" required maxlength="100">
<div class="hint">Given to you by the college IT office.</div>` : ''}
<label for="username">Choose your address</label>
<div class="addr"><input id="username" name="username" required maxlength="32" pattern="[a-zA-Z0-9._-]{3,32}" value="${esc(values.username)}"><span>@${esc(CONFIG.domain)}</span></div>
<label for="password">Password</label>
<input id="password" name="password" type="password" required minlength="${CONFIG.minPasswordLength}" autocomplete="new-password">
<div class="hint">At least ${CONFIG.minPasswordLength} characters.</div>
<label for="confirm">Confirm password</label>
<input id="confirm" name="confirm" type="password" required autocomplete="new-password">
<button type="submit">Create account</button>
</form>`);
}

function successPage(address) {
  const host = `mail.${CONFIG.domain}`;
  return page('Account created', `
<h1>Welcome!</h1>
<p class="ok">Your address <strong>${esc(address)}</strong> is ready.</p>
<p><a href="${esc(CONFIG.webmailUrl)}">Open webmail and sign in</a> with your full address and password.</p>
<p class="sub">To use a phone or desktop mail app, add an account with these settings (most apps detect them automatically):</p>
<table>
<tr><td>Username</td><td>${esc(address)}</td></tr>
<tr><td>Incoming (IMAP)</td><td>${esc(host)}, port 993, SSL/TLS</td></tr>
<tr><td>Outgoing (SMTP)</td><td>${esc(host)}, port 465, SSL/TLS</td></tr>
</table>`);
}

// ---------- CSRF (double-submit cookie) ----------

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function send(res, status, html, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(html);
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  || req.socket.remoteAddress;

// Serialise sign-ups so two people cannot claim the same college ID at once.
let queue = Promise.resolve();
const serial = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

async function handlePost(req, res) {
  const cookies = parseCookies(req);
  const form = Object.fromEntries(new URLSearchParams(await readBody(req)));
  const csrf = cookies.signup_csrf || crypto.randomBytes(16).toString('hex');
  const csrfCookie = `signup_csrf=${csrf}; Path=${CONFIG.basePath}/; HttpOnly; SameSite=Strict; Secure`;
  const values = { fullName: form.fullName, username: form.username, collegeId: form.collegeId };
  const fail = (status, errors) => send(res, status, formPage({ errors, values, csrf }), { 'Set-Cookie': csrfCookie });

  if (!cookies.signup_csrf || form.csrf !== cookies.signup_csrf) {
    return fail(400, ['Your session expired. Please submit the form again.']);
  }
  const ip = clientIp(req);
  if (rateLimited(ip)) {
    return fail(429, ['Too many failed attempts. Please wait 15 minutes and try again.']);
  }

  const v = validate(form);
  if (v.errors.length) {
    if (v.errors.includes('The sign-up code is not correct.')) recordFailure(ip);
    return fail(400, v.errors);
  }

  return serial(async () => {
    const needId = CONFIG.mode === 'id' || CONFIG.mode === 'both';
    let used;
    if (needId) {
      if (!loadAllowedIds().has(v.collegeId)) {
        recordFailure(ip);
        return fail(403, ['That college ID is not on the list. Contact the college IT office if you think this is a mistake.']);
      }
      used = loadUsedIds();
      if (used[v.collegeId]) {
        recordFailure(ip);
        return fail(409, ['An email address has already been created with that college ID. Contact the college IT office if you need help.']);
      }
    }
    try {
      await createAccount(v);
    } catch (e) {
      if (e.userMessage) return fail(400, [e.userMessage]);
      console.error(new Date().toISOString(), 'create failed:', e.message);
      return fail(502, ['Something went wrong creating your account. Please try again later.']);
    }
    const address = `${v.username}@${CONFIG.domain}`;
    if (needId) {
      used[v.collegeId] = { address, createdAt: new Date().toISOString() };
      saveUsedIds(used);
    }
    console.log(new Date().toISOString(), 'created', address, needId ? `id=${v.collegeId}` : '');
    return send(res, 201, successPage(address));
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') return send(res, 200, 'ok');
    if (url.pathname === CONFIG.basePath) return send(res, 301, '', { Location: `${CONFIG.basePath}/` });
    if (url.pathname !== `${CONFIG.basePath}/`) return send(res, 404, page('Not found', '<h1>Not found</h1>'));
    if (req.method === 'GET') {
      const csrf = crypto.randomBytes(16).toString('hex');
      return send(res, 200, formPage({ csrf }), {
        'Set-Cookie': `signup_csrf=${csrf}; Path=${CONFIG.basePath}/; HttpOnly; SameSite=Strict; Secure`,
      });
    }
    if (req.method === 'POST') return await handlePost(req, res);
    return send(res, 405, '', { Allow: 'GET, POST' });
  } catch (e) {
    console.error(new Date().toISOString(), e);
    if (!res.headersSent) send(res, 500, page('Error', '<h1>Something went wrong</h1>'));
  }
});

if (require.main === module) {
  fs.mkdirSync(CONFIG.dataDir, { recursive: true });
  server.listen(CONFIG.port, () => {
    console.log(`Sign-up service on :${CONFIG.port}${CONFIG.basePath}/ (mode: ${CONFIG.mode}, domain: ${CONFIG.domain})`);
  });
}

module.exports = { validate, server, CONFIG };
