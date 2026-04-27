/**
 * MedAlert — Hospital Emergency Response System
 * ─────────────────────────────────────────────
 * Run:  node server.js
 * Deps: npm install express multer nodemailer cors better-sqlite3
 */
'use strict';

require('dotenv').config();

const express    = require('express');
const multer     = require('multer');
const nodemailer = require('nodemailer');
const cors       = require('cors');
const path       = require('path');
const fs         = require('fs');
const PORT = process.env.PORT || 3000;  
// ─── Try to load SQLite (optional — falls back to in-memory) 
let db = null;
try {
  const Database = require('better-sqlite3');
  db = new Database(path.join(__dirname, 'medalert.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS guests (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
  `);
  console.log('✅  SQLite database ready (medalert.db)');
} catch (e) {
  console.warn('⚠️   better-sqlite3 not found — using in-memory store.');
  console.warn('    Run: npm install better-sqlite3   for persistent storage.');
}

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG  — all values are read from environment variables.
//           Copy .env.example → .env and fill in your values locally.
//           On Render, set these in the Environment tab of your service.
// ─────────────────────────────────────────────────────────────────────────────
const CONFIG = {
  PORT: process.env.PORT || 3000,

  STAFF_PASSWORD: process.env.STAFF_PASSWORD || '',

  // Comma-separated in .env → array here
  STAFF_EMAILS: (process.env.STAFF_EMAILS || '')
    .split(',')
    .map(e => e.trim())
    .filter(Boolean),

  SMTP: {
    host:   process.env.SMTP_HOST   || 'smtp.gmail.com',
    port:   Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
    },
    tls: { rejectUnauthorized: false },
  },

  FROM: process.env.SMTP_FROM || '"MedAlert 🏥" <noreply@example.com>',

  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
};
// ─────────────────────────────────────────────────────────────────────────────

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Ensure uploads dir exists
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

// ─── In-memory fallback store ─────────────────────────────────────────────────
let memAlerts = [];
let memGuests = [];

// ─── DB helpers ───────────────────────────────────────────────────────────────
function dbGetAlerts() {
  if (db) return db.prepare('SELECT data FROM alerts ORDER BY rowid DESC').all().map(r => JSON.parse(r.data));
  return memAlerts;
}
function dbSaveAlert(a) {
  if (db) db.prepare('INSERT OR REPLACE INTO alerts (id, data) VALUES (?, ?)').run(a.id, JSON.stringify(a));
  else { const i = memAlerts.findIndex(x => x.id === a.id); if (i >= 0) memAlerts[i] = a; else memAlerts.unshift(a); }
}
function dbUpdateAlert(id, patch) {
  if (db) {
    const row = db.prepare('SELECT data FROM alerts WHERE id=?').get(id);
    if (!row) return null;
    const a = { ...JSON.parse(row.data), ...patch };
    db.prepare('UPDATE alerts SET data=? WHERE id=?').run(JSON.stringify(a), id);
    return a;
  }
  const a = memAlerts.find(x => x.id === id);
  if (!a) return null;
  Object.assign(a, patch);
  return a;
}
function dbDeleteResolved() {
  if (db) {
    const resolved = db.prepare("SELECT id FROM alerts WHERE json_extract(data,'$.status')='RESOLVED'").all();
    const del = db.prepare('DELETE FROM alerts WHERE id=?');
    resolved.forEach(r => del.run(r.id));
  } else {
    memAlerts = memAlerts.filter(a => a.status !== 'RESOLVED');
  }
}

function dbGetGuests() {
  if (db) return db.prepare('SELECT data FROM guests ORDER BY rowid DESC').all().map(r => JSON.parse(r.data));
  return memGuests;
}
function dbSaveGuest(g) {
  if (db) db.prepare('INSERT OR REPLACE INTO guests (id, data) VALUES (?, ?)').run(g.id, JSON.stringify(g));
  else { const i = memGuests.findIndex(x => x.id === g.id); if (i >= 0) memGuests[i] = g; else memGuests.unshift(g); }
}
function dbDeleteGuest(id) {
  if (db) db.prepare('DELETE FROM guests WHERE id=?').run(id);
  else memGuests = memGuests.filter(x => x.id !== id);
}

// ─── MULTER ───────────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename:    (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `resolve-${Date.now()}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only image files accepted.'), false);
    cb(null, true);
  },
});

// ─── NODEMAILER ───────────────────────────────────────────────────────────────
const transporter = nodemailer.createTransport(CONFIG.SMTP);

// Verify SMTP on startup
transporter.verify((err) => {
  if (err) {
    console.error('⚠️  SMTP verification failed:', err.message);
    console.error('   Check your SMTP config in CONFIG.SMTP (user, pass, host, port).');
  } else {
    console.log('✅  SMTP connection verified — emails will send.');
  }
});

// Severity → accent colour
const SEV_COLOR = { CRITICAL: '#e53e3e', HIGH: '#ed8936', MEDIUM: '#d69e2e' };

async function sendAlertEmail(alert, extraRecipients = []) {
  const color = SEV_COLOR[alert.sev] || '#4a6282';
  const to = [...new Set([...CONFIG.STAFF_EMAILS, ...extraRecipients])].join(', ');

  const html = `
<div style="font-family:monospace;background:#050c17;padding:24px;border-radius:12px;max-width:540px;margin:0 auto;">
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:20px;">
    <div style="width:36px;height:36px;background:#e53e3e;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:18px;">🏥</div>
    <div>
      <div style="font-family:sans-serif;font-weight:700;color:#e8f0fe;font-size:15px;">MedAlert — Emergency Notification</div>
      <div style="color:#4a6282;font-size:11px;">City General Hospital</div>
    </div>
  </div>
  <div style="border-left:4px solid ${color};padding:12px 16px;background:#0a1628;border-radius:0 8px 8px 0;margin-bottom:14px;">
    <div style="color:${color};font-weight:700;font-size:13px;letter-spacing:.04em;">${alert.sev} — ${alert.cat} ${alert.emoji}</div>
    <div style="color:#8fa3bf;font-size:12px;margin-top:4px;">📍 ${alert.loc} &nbsp;·&nbsp; 🕐 ${alert.time}</div>
    ${alert.patientName?`<div style="color:#8fa3bf;font-size:11px;margin-top:3px;">👤 Patient: ${alert.patientName}</div>`:''}
  </div>
  <div style="background:#0a1628;border-radius:8px;padding:12px 14px;margin-bottom:10px;border:1px solid #162340;">
    <div style="color:#4a6282;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:5px;">⚡ Immediate Action Required</div>
    <div style="color:#00b5d8;font-size:12px;line-height:1.5;">${alert.action}</div>
  </div>
  <div style="background:#0a1628;border-radius:8px;padding:12px 14px;margin-bottom:10px;border:1px solid #162340;">
    <div style="color:#4a6282;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:5px;">Situation Summary</div>
    <div style="color:#8fa3bf;font-size:12px;line-height:1.5;">${alert.summary}</div>
  </div>
  <div style="background:#0a1628;border-radius:8px;padding:10px 14px;border:1px solid #162340;">
    <div style="color:#4a6282;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px;">Patient / Caller Message</div>
    <div style="color:#4a6282;font-size:12px;font-style:italic;">"${alert.raw}"</div>
  </div>
  <div style="margin-top:14px;display:flex;gap:14px;font-size:11px;color:#4a6282;flex-wrap:wrap;">
    <span>Est. response: ${alert.eta}m</span>
    <span>Confidence: ${Math.round((alert.conf||0)*100)}%</span>
    <span>ID: ${alert.id}</span>
    ${alert.ems ? '<span style="color:#fc8181;font-weight:700;">📞 CALL 112 — EMS REQUIRED</span>' : ''}
  </div>
  <div style="margin-top:18px;text-align:center;font-size:10px;color:#2d4a6e;">
    Sent by MedAlert · City General Hospital Emergency Response System
  </div>
</div>`;

  await transporter.sendMail({
    from:    CONFIG.FROM,
    to,
    subject: `[${alert.sev}] ${alert.cat} Emergency — ${alert.loc}`,
    html,
  });
}

async function sendResolvedEmail(alert, imageUrl) {
  const html = `
<div style="font-family:monospace;background:#050c17;padding:24px;border-radius:12px;max-width:540px;margin:0 auto;">
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:20px;">
    <div style="width:36px;height:36px;background:#38a169;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:18px;">✓</div>
    <div>
      <div style="font-family:sans-serif;font-weight:700;color:#68d391;font-size:15px;">Alert Resolved</div>
      <div style="color:#4a6282;font-size:11px;">MedAlert · City General Hospital</div>
    </div>
  </div>
  <div style="background:#0a1628;border-radius:8px;padding:12px 14px;border:1px solid #1a4731;margin-bottom:14px;">
    <div style="color:#4a6282;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px;">Resolved Alert</div>
    <div style="color:#8fa3bf;font-size:12px;">ID: ${alert.id} &nbsp;·&nbsp; ${alert.cat} at ${alert.loc}</div>
    <div style="color:#4a6282;font-size:11px;margin-top:4px;">Resolved at: ${new Date().toLocaleTimeString('en-US',{hour12:false})}</div>
  </div>
  ${imageUrl ? `<div style="background:#0a1628;border-radius:8px;padding:12px;border:1px solid #162340;">
    <div style="color:#4a6282;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px;">Resolution Photo</div>
    <img src="${imageUrl}" style="width:100%;border-radius:6px;border:1px solid #162340;" />
  </div>` : ''}
  <div style="margin-top:18px;text-align:center;font-size:10px;color:#2d4a6e;">
    Sent by MedAlert · City General Hospital Emergency Response System
  </div>
</div>`;

  await transporter.sendMail({
    from:    CONFIG.FROM,
    to:      CONFIG.STAFF_EMAILS.join(', '),
    subject: `[RESOLVED] ${alert.cat} — ${alert.loc} (ID: ${alert.id})`,
    html,
  });
}

// ─── ALERT ROUTES ─────────────────────────────────────────────────────────────

// GET all alerts
app.get('/api/alerts', (req, res) => {
  res.json(dbGetAlerts());
});

// POST new alert
app.post('/api/alert', async (req, res) => {
  const alert = {
    ...req.body,
    status: req.body.status || 'INCOMING',
    time:   req.body.time   || new Date().toLocaleTimeString('en-US', { hour12: false }),
  };
  dbSaveAlert(alert);

  // Collect patient email recipients who match this alert type
  const guests = dbGetGuests();
  const guestEmails = guests
    .map(g => g.email)
    .filter(Boolean);

  sendAlertEmail(alert, guestEmails).catch(err =>
    console.error('⚠️  Alert email error:', err.message)
  );

  res.json({ ok: true, id: alert.id });
});

// PATCH acknowledge
app.patch('/api/alert/:id/acknowledge', (req, res) => {
  const a = dbUpdateAlert(req.params.id, { status: 'ACKNOWLEDGED' });
  if (!a) return res.status(404).json({ error: 'Alert not found' });
  res.json({ ok: true });
});

// POST resolve with photo
app.post('/api/alert/:id/resolve', upload.single('photo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'A resolution photo is required.' });

  const patch = {
    status:     'RESOLVED',
    resolvedAt: new Date().toLocaleTimeString('en-US', { hour12: false }),
    photoUrl:   `/uploads/${req.file.filename}`,
  };
  const a = dbUpdateAlert(req.params.id, patch);
  if (!a) return res.status(404).json({ error: 'Alert not found' });

  const baseUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${CONFIG.PORT}`;
  const fullUrl = `${baseUrl}${a.photoUrl}`;
  sendResolvedEmail(a, fullUrl).catch(err =>
    console.error('⚠️  Resolve email error:', err.message)
  );

  res.json({ ok: true, photoUrl: a.photoUrl });
});


// DELETE dismiss alert (false alarm) — staff password verified on frontend
app.delete('/api/alert/:id/dismiss', (req, res) => {
  if (db) {
    db.prepare('DELETE FROM alerts WHERE id=?').run(req.params.id);
  } else {
    memAlerts = memAlerts.filter(a => a.id !== req.params.id);
  }
  res.json({ ok: true });
});

// DELETE resolved alerts
app.delete('/api/alerts/resolved', (req, res) => {
  dbDeleteResolved();
  res.json({ ok: true });
});


// ─── GEMINI TRIAGE ────────────────────────────────────────────────────────────

async function getGeminiTriage(alert) {
  if (!CONFIG.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set in environment.');

  const prompt = `You are an expert hospital emergency triage AI assistant.
Analyze this incoming emergency alert and provide a structured triage plan for hospital staff.

Alert Details:
- Category: ${alert.cat || 'Unknown'}
- Severity: ${alert.sev || 'Unknown'}
- Location: ${alert.loc || 'Unknown'}
- Patient: ${alert.patientName || 'Unknown'}
- Raw message from patient/caller: "${alert.raw || ''}"
- Situation summary: "${alert.summary || ''}"
- Estimated response time: ${alert.eta || '?'} minutes
- EMS required: ${alert.ems ? 'YES' : 'No'}

Respond ONLY with a valid JSON object (no markdown, no code fences) with exactly these fields:
{
  "triagePriority": "IMMEDIATE | URGENT | DELAYED | MINOR",
  "immediateActions": ["action 1", "action 2", "action 3"],
  "requiredPersonnel": ["role 1", "role 2"],
  "equipmentNeeded": ["item 1", "item 2"],
  "warningFlags": ["flag 1"],
  "estimatedStabilizationTime": "e.g. 10-15 minutes",
  "aiConfidence": "HIGH | MEDIUM | LOW",
  "notes": "Any critical contextual notes for staff"
}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${CONFIG.GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
      }),
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${err}`);
  }

  const data = await res.json();
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const clean = raw.replace(/```json|```/g, '').trim();
  return JSON.parse(clean);
}

// POST /api/alert/:id/triage — Gemini AI triage plan for staff
app.post('/api/alert/:id/triage', async (req, res) => {
  const alerts = dbGetAlerts();
  const alert = alerts.find(a => a.id === req.params.id);
  if (!alert) return res.status(404).json({ error: 'Alert not found' });

  try {
    const triage = await getGeminiTriage(alert);
    dbUpdateAlert(alert.id, { triage });
    res.json({ ok: true, triage });
  } catch (err) {
    console.error('⚠️  Gemini triage error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── GUEST / PATIENT ROUTES ───────────────────────────────────────────────────

// GET all registered guests
app.get('/api/guests', (req, res) => {
  res.json(dbGetGuests());
});

// POST register guest
app.post('/api/guest/register', (req, res) => {
  const guest = {
    ...req.body,
    registeredAt: req.body.registeredAt || new Date().toLocaleTimeString('en-US', { hour12: false }),
  };
  if (!guest.id || !guest.name || !guest.email) {
    return res.status(400).json({ error: 'id, name, and email are required.' });
  }
  dbSaveGuest(guest);
  res.json({ ok: true, id: guest.id });
});

// DELETE discharge guest
app.delete('/api/guest/:id', (req, res) => {
  dbDeleteGuest(req.params.id);
  res.json({ ok: true });
});

// ─── START ────────────────────────────────────────────────────────────────────
app.listen(CONFIG.PORT, () => {
  console.log(`\n🏥  MedAlert backend running at http://localhost:${CONFIG.PORT}`);
  console.log(`    Staff emails : ${CONFIG.STAFF_EMAILS.join(', ')}`);
  console.log(`    Storage      : ${db ? 'SQLite (medalert.db)' : 'In-memory (install better-sqlite3 for persistence)'}`);
  console.log(`\n    To fix emails, set SMTP.auth.user and SMTP.auth.pass in CONFIG.\n`);
});
