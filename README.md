# MedAlert — Hospital Emergency Response System

A professional hospital emergency management system with real-time staff alerts via email and photo-verified incident resolution.

---

## Quick Setup (Local)

### 1. Install dependencies
```bash
npm install
```

### 2. Create your `.env` file
```bash
cp .env.example .env
```
Then open `.env` and fill in your values — **never commit this file**.

```env
PORT=3000
STAFF_PASSWORD=your_strong_password

# Comma-separated, no spaces
STAFF_EMAILS=manager@yourhospital.com,security@yourhospital.com

SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-gmail@gmail.com
SMTP_PASS=xxxx xxxx xxxx xxxx
SMTP_FROM="MedAlert 🏥" <your-gmail@gmail.com>
```

**Gmail App Password setup:**
1. Go to Google Account → Security → 2-Step Verification (must be ON)
2. Search "App passwords" → Create one named "MedAlert"
3. Paste the 16-character password into `SMTP_PASS`

### 3. Start the server
```bash
npm start
```

Open **http://localhost:3000** in your browser.

---

## Deploying to Render

1. Push your repo to GitHub (`.env` and `medalert.db` are gitignored — safe to push).
2. Go to [render.com](https://render.com) → **New → Web Service** → connect your repo.
3. Set these in the **Environment** tab on Render (same keys as your `.env`):

| Key | Value |
|-----|-------|
| `STAFF_PASSWORD` | your strong password |
| `STAFF_EMAILS` | comma-separated emails |
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_SECURE` | `false` |
| `SMTP_USER` | your Gmail |
| `SMTP_PASS` | your 16-char app password |
| `SMTP_FROM` | `"MedAlert 🏥" <your-gmail@gmail.com>` |

4. Build command: `npm install`
5. Start command: `npm start`

> **Note:** Render's free tier spins down after inactivity. For a persistent SQLite DB, add a Render Disk mounted at `/opt/render/project/src` or switch to a hosted DB.

---

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/alerts` | Fetch all alerts |
| POST | `/api/alert` | Create new alert (triggers email) |
| PATCH | `/api/alert/:id/acknowledge` | Mark as acknowledged |
| POST | `/api/alert/:id/resolve` | Resolve with photo upload (triggers email) |
| DELETE | `/api/alerts/resolved` | Clear all resolved alerts |
| GET | `/api/guests` | List registered patients |
| POST | `/api/guest/register` | Register a patient |
| DELETE | `/api/guest/:id` | Discharge a patient |

---

## File Structure

```
medalert/
├── server.js          ← Express backend
├── index.html         ← Frontend (served by Express)
├── package.json
├── .env.example       ← Template — copy to .env and fill in values
├── .env               ← Your secrets (gitignored — never commit)
├── .gitignore
├── uploads/           ← Resolution photos (gitignored)
└── README.md
```

---

## Other SMTP Providers

```
# Outlook / Office 365
SMTP_HOST=smtp.office365.com
SMTP_PORT=587

# Custom SMTP
SMTP_HOST=mail.yourhospital.com
SMTP_PORT=465
SMTP_SECURE=true
```
