/**
 * Environment Variables:
 *   DATABASE_URL          - PostgreSQL connection string
 *   JWT_SECRET            - Long random secret for signing access JWTs
 *   CORS_ORIGINS          - Comma-separated allowed origins (e.g. https://bookmyguard-production.up.railway.app)
 *   BREVO_ENABLED         - Set to "true" to enable email delivery (otherwise dev_code is returned)
 *   BREVO_API_KEY         - Brevo API key
 *   BREVO_SENDER_EMAIL    - Brevo verified sender email
 *   BREVO_SENDER_NAME     - Brevo sender display name
 *   GMAIL_USER            - Optional Gmail SMTP fallback user
 *   GMAIL_APP_PASSWORD    - Optional Gmail SMTP app password
 *   GOOGLE_CLIENT_ID      - Optional Google OAuth client ID
 *   FACEBOOK_APP_ID       - Optional Facebook OAuth app ID
 *   FACEBOOK_APP_SECRET   - Optional Facebook OAuth app secret
 *
 * Odoo Note:
 *   Odoo API integration is NOT active during pilot; it requires Odoo Custom plan
 *   (external API) plus a sync module. Do not add Odoo API calls to server.js yet.
 */
require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');
let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch {}

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost')
    ? { rejectUnauthorized: false }
    : false
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const NODE_ENV = process.env.NODE_ENV || 'development';
const BREVO_ENABLED = process.env.BREVO_ENABLED === 'true';

const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (NODE_ENV !== 'production' && allowedOrigins.length === 0) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  }
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- HELPERS ----------
const query = (text, params) => pool.query(text, params);

async function audit(userId, role, action, entityType, entityId, metadata = {}) {
  try {
    await query(
      `INSERT INTO audit_log (user_id, role, action, entity_type, entity_id, metadata)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [userId, role, action, entityType, entityId, metadata]
    );
  } catch (e) { console.error('audit error', e.message); }
}

async function addEvent(bookingId, eventType, actorId, actorRole, metadata = {}) {
  try {
    await query(
      `INSERT INTO booking_events (booking_id, event_type, actor_id, actor_role, metadata)
       VALUES ($1,$2,$3,$4,$5)`,
      [bookingId, eventType, actorId, actorRole, metadata]
    );
  } catch (e) { console.error('event error', e.message); }
}

// ---------- GMAIL SMTP MAILER ----------
let mailer = null;
function getMailer() {
  if (mailer) return mailer;
  if (!nodemailer || !process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) return null;
  mailer = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.GMAIL_USER,
      pass: process.env.GMAIL_APP_PASSWORD
    }
  });
  return mailer;
}

const APP_URL = (process.env.CORS_ORIGINS || 'https://bookmyguard-production.up.railway.app').split(',')[0].trim();

async function sendEmail(to, subject, html) {
  if (!to) return { skipped: true };

  // 1) Brevo REST API when BREVO_ENABLED=true
  if (BREVO_ENABLED && process.env.BREVO_API_KEY) {
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'content-type': 'application/json',
          'api-key': process.env.BREVO_API_KEY
        },
        body: JSON.stringify({
          sender: {
            name: process.env.BREVO_SENDER_NAME || 'BookMyGuard',
            email: process.env.BREVO_SENDER_EMAIL || 'noreply@bookmyguard.in'
          },
          to: [{ email: to }],
          subject,
          htmlContent: html
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error('Brevo send error:', data);
        return { error: true, message: data.message || 'Brevo error' };
      }
      console.log(`[BREVO EMAIL SENT] to=${to} | id=${data.messageId || 'ok'}`);
      return { sent: true, provider: 'brevo', id: data.messageId };
    } catch (e) {
      console.error('Brevo fetch error:', e.message);
      return { error: true, message: e.message };
    }
  }

  // 2) Gmail SMTP fallback
  const t = getMailer();
  if (!t) {
    console.log(`[EMAIL SKIPPED — Mailer not configured] to=${to} | subject=${subject}`);
    return { skipped: true };
  }
  try {
    const info = await t.sendMail({
      from: `"BookMyGuard" <${process.env.GMAIL_USER}>`,
      to,
      subject,
      html
    });
    console.log(`[EMAIL SENT] to=${to} | id=${info.messageId}`);
    return { sent: true, provider: 'gmail', id: info.messageId };
  } catch (e) {
    console.error('Gmail send error:', e.message);
    return { error: true, message: e.message };
  }
}

function emailLayout({ title, subtitle = '', badge = 'BOOKMYGUARD', badgeBg = '#FFF7ED', badgeColor = '#C2410C', bodyHtml, ctaText, ctaUrl }) {
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F3F4F6;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background:#FFFFFF;border-radius:16px;overflow:hidden;box-shadow:0 12px 32px rgba(13,17,23,0.10);">
          <!-- Dark Navy Header with BookMyGuard Logo -->
          <tr>
            <td style="background:linear-gradient(135deg,#0D1117 0%,#1F2937 100%);padding:24px 28px;border-bottom:4px solid #FF6A00;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <table role="presentation" cellspacing="0" cellpadding="0">
                      <tr>
                        <td style="width:42px;height:42px;background:#111827;border:2px solid #FF6A00;border-radius:10px;text-align:center;vertical-align:middle;">
                          <span style="font-size:22px;font-weight:900;color:#FF6A00;font-family:Georgia,serif;line-height:42px;">B</span>
                        </td>
                        <td style="padding-left:12px;">
                          <div style="font-size:20px;font-weight:800;color:#FFFFFF;letter-spacing:-0.3px;">BookMy<span style="color:#FF6A00;">Guard</span></div>
                          <div style="font-size:11px;color:#9CA3AF;letter-spacing:0.8px;text-transform:uppercase;">PSARA-Verified Security Marketplace</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:5px 11px;border-radius:999px;font-size:11px;font-weight:700;background:${badgeBg};color:${badgeColor};letter-spacing:0.5px;">${badge}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Title & Body -->
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0D1117;">${title}</h1>
              ${subtitle ? `<p style="margin:0 0 20px;font-size:14px;color:#6B7280;">${subtitle}</p>` : '<div style="height:12px"></div>'}
              ${bodyHtml}
              ${ctaText && ctaUrl ? `
                <div style="margin-top:24px;text-align:center;">
                  <a href="${ctaUrl}" style="display:inline-block;background:linear-gradient(135deg,#FF6A00,#E55A00);color:#FFFFFF;text-decoration:none;font-weight:700;font-size:14px;padding:13px 28px;border-radius:10px;box-shadow:0 6px 16px rgba(255,106,0,0.28);">${ctaText}</a>
                </div>` : ''}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background:#F9FAFB;padding:16px 28px;border-top:1px solid #E5E7EB;font-size:12px;color:#6B7280;text-align:center;">
              <div>BookMyGuard · Bengaluru Pilot · 24/7 SOS &amp; Verified Guard Dispatch</div>
              <div style="margin-top:4px;color:#9CA3AF;">This is an automated security notification. If you didn't initiate this action, contact support immediately.</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendWelcomeEmail(user, isFirstLogin = false) {
  if (!user?.email) return;
  const roleLabel = (user.role || 'customer').toUpperCase();
  const dashMap = { customer: 'customer.html', agency: 'agency.html', guard: 'guard.html', admin: 'admin.html' };
  const dashUrl = `${APP_URL}/${dashMap[user.role] || 'customer.html'}`;
  const timeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

  const html = emailLayout({
    title: isFirstLogin ? 'Welcome to BookMyGuard!' : 'New Sign-In to Your Account',
    subtitle: isFirstLogin
      ? 'Your verified account is active and ready for PSARA-verified security dispatch.'
      : `We noticed a fresh sign-in to your ${roleLabel} account.`,
    badge: isFirstLogin ? 'ACCOUNT ACTIVE' : 'LOGIN ALERT',
    badgeBg: '#ECFDF5',
    badgeColor: '#047857',
    bodyHtml: `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:16px;margin-bottom:18px;">
        <tr>
          <td style="padding:6px 0;font-size:13px;color:#6B7280;">Account</td>
          <td align="right" style="padding:6px 0;font-size:13px;font-weight:700;color:#111827;">${user.email}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;font-size:13px;color:#6B7280;">Role</td>
          <td align="right" style="padding:6px 0;font-size:13px;font-weight:700;color:#FF6A00;">${roleLabel}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;font-size:13px;color:#6B7280;">Time (IST)</td>
          <td align="right" style="padding:6px 0;font-size:13px;font-weight:600;color:#111827;">${timeStr}</td>
        </tr>
      </table>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:8px;">
        <tr>
          <td width="33%" style="padding:8px;background:#FFF7ED;border-radius:10px;text-align:center;vertical-align:top;">
            <div style="font-size:18px;">🛡️</div>
            <div style="font-size:12px;font-weight:700;color:#111827;margin-top:4px;">PSARA Verified</div>
            <div style="font-size:11px;color:#6B7280;">Licensed agencies</div>
          </td>
          <td width="8"></td>
          <td width="33%" style="padding:8px;background:#EFF6FF;border-radius:10px;text-align:center;vertical-align:top;">
            <div style="font-size:18px;">📍</div>
            <div style="font-size:12px;font-weight:700;color:#111827;margin-top:4px;">Live Tracking</div>
            <div style="font-size:11px;color:#6B7280;">4-digit arrival code</div>
          </td>
          <td width="8"></td>
          <td width="33%" style="padding:8px;background:#FEF2F2;border-radius:10px;text-align:center;vertical-align:top;">
            <div style="font-size:18px;">🚨</div>
            <div style="font-size:12px;font-weight:700;color:#111827;margin-top:4px;">24/7 SOS</div>
            <div style="font-size:11px;color:#6B7280;">Instant ops alert</div>
          </td>
        </tr>
      </table>`,
    ctaText: 'Open Your Dashboard',
    ctaUrl: dashUrl
  });

  return sendEmail(user.email, isFirstLogin ? 'Welcome to BookMyGuard — Account Ready' : 'BookMyGuard Sign-In Notification', html);
}

async function notifyNearbyGuardsAndAgencies(booking) {
  try {
    const sched = new Date(booking.scheduled_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

    // Notify available guards who have linked user accounts
    const guardsRes = await query(
      `SELECT g.id, g.name, u.email
       FROM guards g
       JOIN users u ON g.user_id = u.id
       WHERE g.status = 'available' AND u.email IS NOT NULL AND u.status = 'active'
       LIMIT 25`
    );
    for (const g of guardsRes.rows) {
      const html = emailLayout({
        title: 'New Nearby Guard Duty Alert',
        subtitle: `Hi ${g.name || 'Guard'}, a new security request is open near your service area.`,
        badge: 'NEW DUTY ALERT',
        badgeBg: '#FEF3C7',
        badgeColor: '#B45309',
        bodyHtml: `
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:12px;padding:16px;">
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Booking Ref</td><td align="right" style="font-weight:800;color:#0D1117;">${booking.booking_ref}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Service</td><td align="right" style="font-weight:700;color:#FF6A00;text-transform:uppercase;">${booking.service_type}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Location</td><td align="right" style="font-weight:600;color:#111827;">${booking.location}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Schedule</td><td align="right" style="font-weight:600;color:#111827;">${sched} · ${booking.duration_hours}h</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Est. Payout</td><td align="right" style="font-size:16px;font-weight:800;color:#047857;">₹${booking.agency_payable || booking.price_total || 0}</td></tr>
          </table>`,
        ctaText: 'View Guard Dashboard',
        ctaUrl: `${APP_URL}/guard.html`
      });
      await sendEmail(g.email, `New Nearby Duty Alert — ${booking.booking_ref} (${booking.service_type})`, html);
    }

    // Notify verified agencies so they can accept and dispatch
    const agenciesRes = await query(
      `SELECT a.name, u.email
       FROM agencies a
       JOIN users u ON a.user_id = u.id
       WHERE a.status = 'verified' AND u.email IS NOT NULL
       LIMIT 25`
    );
    for (const a of agenciesRes.rows) {
      const html = emailLayout({
        title: 'New Booking Request Matching',
        subtitle: `${a.name} — A customer requested ${booking.guard_count || 1} guard(s) in your territory.`,
        badge: 'AGENCY DISPATCH',
        badgeBg: '#EFF6FF',
        badgeColor: '#1D4ED8',
        bodyHtml: `
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:16px;">
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Booking Ref</td><td align="right" style="font-weight:800;">${booking.booking_ref}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Location</td><td align="right" style="font-weight:600;">${booking.location}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Schedule</td><td align="right" style="font-weight:600;">${sched} (${booking.duration_hours}h)</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Agency Payable</td><td align="right" style="font-weight:800;color:#047857;">₹${booking.agency_payable || 0}</td></tr>
          </table>`,
        ctaText: 'Accept Request in Agency Portal',
        ctaUrl: `${APP_URL}/agency.html`
      });
      await sendEmail(a.email, `New Booking Request — ${booking.booking_ref}`, html);
    }
  } catch (e) {
    console.error('notifyNearbyGuardsAndAgencies error:', e.message);
  }
}

// ---------- AUTH HELPERS ----------
function generateOtp() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function hashToken(t) {
  return crypto.createHash('sha256').update(String(t)).digest('hex');
}

async function issueTokens(user) {
  const access = jwt.sign(
    { userId: user.id, role: user.role, email: user.email },
    JWT_SECRET,
    { expiresIn: '15m' }
  );
  const refresh = crypto.randomBytes(48).toString('hex');
  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
    [user.id, hashToken(refresh)]
  );
  return { access, refresh };
}

async function sendOtpEmail(email, code, purpose) {
  const subjects = {
    verify: 'Your BookMyGuard verification code',
    signup: 'Your BookMyGuard verification code',
    reset: 'BookMyGuard password reset code'
  };
  const subject = subjects[purpose] || 'Your BookMyGuard verification code';
  const isReset = purpose === 'reset';
  const html = emailLayout({
    title: isReset ? 'Password Reset Code' : 'Verify Your Email',
    subtitle: isReset
      ? 'Use this 6-digit code to reset your BookMyGuard password.'
      : 'Enter this 6-digit code to activate your BookMyGuard account.',
    badge: isReset ? 'PASSWORD RESET' : 'VERIFICATION',
    badgeBg: '#FFF7ED',
    badgeColor: '#C2410C',
    bodyHtml: `
      <div style="background:#FFF7ED;border:2px dashed #FF6A00;border-radius:14px;padding:20px;text-align:center;margin:12px 0 16px;">
        <div style="font-size:11px;font-weight:700;color:#9A3412;letter-spacing:1.2px;text-transform:uppercase;margin-bottom:6px;">One-Time Code (Valid 10 Minutes)</div>
        <div style="font-size:36px;font-weight:900;letter-spacing:10px;color:#0D1117;font-family:'Courier New',monospace;">${code}</div>
      </div>
      <p style="font-size:13px;color:#6B7280;margin:0;">Never share this code with anyone. BookMyGuard staff will never ask for your OTP.</p>`
  });
  return sendEmail(email, subject, html);
}

const rateLimitMap = new Map();
function rateLimit(key, max, windowSec) {
  const now = Date.now();
  const windowMs = windowSec * 1000;
  const entry = rateLimitMap.get(key);
  if (!entry || now - entry.start > windowMs) {
    rateLimitMap.set(key, { count: 1, start: now });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}

// ---------- AUTH MIDDLEWARE ----------
function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(header.replace('Bearer ', ''), JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

function issueToken(user) {
  return jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}

// ---------- HEALTH ----------
app.get('/health', (req, res) => res.json({ status: 'ok', time: new Date() }));

app.get('/health/email', (req, res) => res.json({
  provider: BREVO_ENABLED ? 'brevo' : 'gmail-smtp',
  brevo_enabled: BREVO_ENABLED,
  configured: (BREVO_ENABLED && !!process.env.BREVO_API_KEY) || !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
  sender: BREVO_ENABLED
    ? (process.env.BREVO_SENDER_EMAIL || null)
    : (process.env.GMAIL_USER ? process.env.GMAIL_USER.replace(/(.{2}).+(@.*)/, '$1***$2') : null)
}));

// ---------- PUBLIC CONFIG ----------
app.get('/api/config', async (req, res) => {
  try {
    const result = await query(`SELECT key, value FROM app_config`);
    const cfg = {};
    for (const row of result.rows) cfg[row.key] = row.value;
    res.json({
      google_client_id: process.env.GOOGLE_CLIENT_ID || null,
      facebook_app_id: process.env.FACEBOOK_APP_ID || null,
      email_configured: BREVO_ENABLED || !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
      razorpay_mode: (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) ? 'live' : 'demo',
      sms_enabled: process.env.SMS_ENABLED === 'true',
      node_env: NODE_ENV,
      ...cfg
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// OAUTH HELPERS
// ============================================================
async function verifyGoogleIdToken(idToken) {
  const r = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
  );
  const data = await r.json();
  if (!r.ok || data.error) throw new Error(data.error_description || 'Invalid Google token');
  if (process.env.GOOGLE_CLIENT_ID && data.aud !== process.env.GOOGLE_CLIENT_ID) {
    throw new Error('Google token audience mismatch');
  }
  if (data.email_verified !== 'true' && data.email_verified !== true) {
    throw new Error('Google email not verified');
  }
  return {
    id: data.sub,
    email: data.email,
    name: data.name || data.email.split('@')[0],
    avatar: data.picture || null
  };
}

async function verifyFacebookToken(accessToken) {
  const appToken = `${process.env.FACEBOOK_APP_ID}|${process.env.FACEBOOK_APP_SECRET}`;
  const dbg = await fetch(
    `https://graph.facebook.com/debug_token?input_token=${encodeURIComponent(accessToken)}&access_token=${encodeURIComponent(appToken)}`
  );
  const dbgJson = await dbg.json();
  if (!dbgJson.data || !dbgJson.data.is_valid) throw new Error('Invalid Facebook token');
  if (process.env.FACEBOOK_APP_ID && dbgJson.data.app_id !== process.env.FACEBOOK_APP_ID) {
    throw new Error('Facebook app mismatch');
  }
  const me = await fetch(
    `https://graph.facebook.com/me?fields=id,name,email,picture.type(large)&access_token=${encodeURIComponent(accessToken)}`
  );
  const profile = await me.json();
  if (profile.error) throw new Error(profile.error.message);
  if (!profile.email) throw new Error('Facebook account has no email');
  return {
    id: profile.id,
    email: profile.email,
    name: profile.name || profile.email.split('@')[0],
    avatar: profile.picture?.data?.url || null
  };
}

async function upsertOAuthUser(provider, profile, requestedRole) {
  const idColumn = provider === 'google' ? 'google_id' : 'facebook_id';
  const role = ['customer', 'agency', 'guard'].includes(requestedRole) ? requestedRole : 'customer';

  // 1) Already linked
  let found = await query(`SELECT * FROM users WHERE ${idColumn}=$1`, [profile.id]);
  if (found.rows[0]) {
    return { user: found.rows[0], isNew: false };
  }

  // 2) Existing email — link provider
  found = await query(`SELECT * FROM users WHERE email=$1`, [profile.email]);
  if (found.rows[0]) {
    const u = found.rows[0];
    await query(
      `UPDATE users SET ${idColumn}=$1, avatar_url=COALESCE(avatar_url,$2),
        name=COALESCE(name,$3), email_verified=TRUE WHERE id=$4`,
      [profile.id, profile.avatar, profile.name, u.id]
    );
    return { user: { ...u, [idColumn]: profile.id, email_verified: true }, isNew: false };
  }

  // 3) Brand new user
  const ins = await query(
    `INSERT INTO users (email, password_hash, role, phone, name, avatar_url, email_verified, ${idColumn}, auth_provider)
     VALUES ($1, NULL, $2, NULL, $3, $4, TRUE, $5, $6)
     RETURNING id, email, role, name, avatar_url, email_verified`,
    [profile.email, role, profile.name, profile.avatar, profile.id, provider]
  );
  await audit(ins.rows[0].id, role, `oauth_signup_${provider}`, 'user', ins.rows[0].id);
  return { user: ins.rows[0], isNew: true };
}

// ============================================================
// AUTH — LOCAL
// ============================================================
app.post('/api/auth/register', async (req, res) => {
  try {
    if (!rateLimit(`register:${req.ip}`, 10, 600)) {
      return res.status(429).json({ error: 'Too many registration attempts. Please try again later.' });
    }
    const { email, password, phone, name, signup_token } = req.body;
    const normEmail = String(email || '').trim().toLowerCase();
    if (!normEmail || !password) return res.status(400).json({ error: 'Missing fields' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    const existing = await query(`SELECT id FROM users WHERE email=$1`, [normEmail]);
    if (existing.rows[0]) return res.status(409).json({ error: 'Email already registered' });

    let preVerified = false;
    if (signup_token) {
      try {
        const decoded = jwt.verify(signup_token, JWT_SECRET);
        if (decoded.purpose === 'signup_verified' && decoded.email === normEmail) {
          preVerified = true;
        }
      } catch {}
      if (!preVerified) return res.status(400).json({ error: 'Email verification expired. Please verify OTP again.' });
    }

    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (email, password_hash, role, phone, name, auth_provider, status, email_verified, consent_at, last_login_at)
       VALUES ($1,$2,'customer',$3,$4,'local',$5,$6,NOW(),$7)
       RETURNING id, email, role, phone, name, email_verified, status`,
      [normEmail, hash, phone || null, name || null, preVerified ? 'active' : 'unverified', preVerified, preVerified ? new Date() : null]
    );
    const user = result.rows[0];

    if (preVerified) {
      const { access, refresh } = await issueTokens(user);
      await audit(user.id, user.role, 'register_verified', 'user', user.id);
      sendWelcomeEmail(user, true).catch(() => {});
      return res.json({
        ok: true,
        user: { id: user.id, email: user.email, role: user.role, phone: user.phone },
        token: access,
        refresh
      });
    }

    const code = generateOtp();
    await query(
      `INSERT INTO otp_codes (email, code, purpose, expires_at, channel)
       VALUES ($1,$2,'verify', NOW() + INTERVAL '10 minutes', 'email')`,
      [normEmail, code]
    );
    await sendOtpEmail(normEmail, code, 'verify');
    await audit(user.id, user.role, 'register_pending_otp', 'user', user.id);

    res.json({
      pending: true,
      message: 'Verification code sent to email',
      email: normEmail,
      dev_code: BREVO_ENABLED ? undefined : code
    });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email already registered' });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const normEmail = String(email || '').trim().toLowerCase();
    if (!rateLimit(`login:${req.ip}:${normEmail}`, 8, 600)) {
      return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
    }

    const result = await query(`SELECT * FROM users WHERE email=$1`, [normEmail]);
    const user = result.rows[0];
    if (!user || !user.password_hash || !(await bcrypt.compare(String(password || ''), user.password_hash))) {
      await audit(user ? user.id : null, user ? user.role : null, 'login_failed', 'user', user ? user.id : null, { email: normEmail });
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (user.status === 'unverified') {
      return res.status(403).json({ error: 'Email not verified', needs_verification: true, email: user.email });
    }
    if (user.status === 'suspended') {
      return res.status(403).json({ error: 'Account suspended' });
    }

    const isFirstLogin = !user.last_login_at;
    const { access, refresh } = await issueTokens(user);
    await query(`UPDATE users SET last_login_at=NOW() WHERE id=$1`, [user.id]);
    await audit(user.id, user.role, 'login_success', 'user', user.id);
    sendWelcomeEmail(user, isFirstLogin).catch(() => {});

    res.json({
      user: { id: user.id, email: user.email, role: user.role, phone: user.phone },
      token: access,
      refresh
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- OAUTH ENDPOINTS ----------
app.post('/api/auth/google', async (req, res) => {
  try {
    const { id_token, role } = req.body;
    if (!id_token) return res.status(400).json({ error: 'Missing Google id_token' });
    const profile = await verifyGoogleIdToken(id_token);
    const { user, isNew } = await upsertOAuthUser('google', profile, role);
    const { access, refresh } = await issueTokens(user);
    await audit(user.id, user.role, 'oauth_login_google', 'user', user.id);
    sendWelcomeEmail(user, isNew).catch(() => {});
    res.json({
      user: {
        id: user.id, email: user.email, role: user.role,
        name: user.name, avatar_url: user.avatar_url,
        email_verified: true
      },
      token: access,
      refresh,
      is_new: isNew
    });
  } catch (e) { res.status(401).json({ error: e.message }); }
});

app.post('/api/auth/facebook', async (req, res) => {
  try {
    const { access_token, role } = req.body;
    if (!access_token) return res.status(400).json({ error: 'Missing Facebook access_token' });
    const profile = await verifyFacebookToken(access_token);
    const { user, isNew } = await upsertOAuthUser('facebook', profile, role);
    const { access, refresh } = await issueTokens(user);
    await audit(user.id, user.role, 'oauth_login_facebook', 'user', user.id);
    sendWelcomeEmail(user, isNew).catch(() => {});
    res.json({
      user: {
        id: user.id, email: user.email, role: user.role,
        name: user.name, avatar_url: user.avatar_url,
        email_verified: true
      },
      token: access,
      refresh,
      is_new: isNew
    });
  } catch (e) { res.status(401).json({ error: e.message }); }
});

// ---------- OTP ----------
app.post('/api/auth/otp/send', async (req, res) => {
  try {
    if (!rateLimit(`otp_send:${req.ip}`, 6, 600)) {
      return res.status(429).json({ error: 'Too many OTP requests. Please try again later.' });
    }
    const { email, purpose = 'verify', check_available } = req.body;
    const normEmail = String(email || '').trim().toLowerCase();
    if (!normEmail) return res.status(400).json({ error: 'Email required' });

    if (check_available) {
      const exists = await query(`SELECT id FROM users WHERE email=$1`, [normEmail]);
      if (exists.rows[0]) return res.status(409).json({ error: 'Email already registered. Please log in.' });
    }

    const last = await query(
      `SELECT created_at FROM otp_codes WHERE email=$1 ORDER BY created_at DESC LIMIT 1`,
      [normEmail]
    );
    if (last.rows[0]) {
      const elapsedSec = (Date.now() - new Date(last.rows[0].created_at).getTime()) / 1000;
      if (elapsedSec < 45) {
        const wait = Math.ceil(45 - elapsedSec);
        return res.status(429).json({ error: `Please wait ${wait}s before requesting another code`, wait });
      }
    }

    const code = generateOtp();
    await query(
      `INSERT INTO otp_codes (email, code, purpose, expires_at, channel)
       VALUES ($1,$2,$3, NOW() + INTERVAL '10 minutes', 'email')`,
      [normEmail, code, purpose]
    );
    await sendOtpEmail(normEmail, code, purpose);

    res.json({
      ok: true,
      dev_code: BREVO_ENABLED ? undefined : code
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/otp/verify', async (req, res) => {
  try {
    const { email, code, purpose = 'verify' } = req.body;
    const normEmail = String(email || '').trim().toLowerCase();
    const normCode = String(code || '').trim();
    if (!normEmail || !normCode) return res.status(400).json({ error: 'Email and code required' });

    const result = await query(
      `SELECT * FROM otp_codes WHERE email=$1 AND purpose=$2 AND used=false AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [normEmail, purpose]
    );
    const otp = result.rows[0];
    if (!otp) return res.status(400).json({ error: 'Invalid or expired OTP' });

    if (otp.attempts >= 5) {
      await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [otp.id]);
      return res.status(429).json({ error: 'Too many failed attempts. Request a new code.' });
    }

    if (otp.code !== normCode) {
      await query(`UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1`, [otp.id]);
      return res.status(400).json({ error: 'Invalid OTP code' });
    }

    await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [otp.id]);

    const userRes = await query(`SELECT * FROM users WHERE email=$1`, [normEmail]);
    let user = userRes.rows[0];
    if (!user) {
      if (purpose === 'verify') {
        const signup_token = jwt.sign(
          { email: normEmail, purpose: 'signup_verified' },
          JWT_SECRET,
          { expiresIn: '15m' }
        );
        return res.json({ ok: true, pre_verified: true, email: normEmail, signup_token });
      }
      return res.status(404).json({ error: 'User not found' });
    }

    if (purpose === 'verify') {
      const upd = await query(
        `UPDATE users SET status='active', email_verified=true WHERE id=$1 RETURNING *`,
        [user.id]
      );
      user = upd.rows[0];
    }

    const { access, refresh } = await issueTokens(user);
    await audit(user.id, user.role, 'email_verified', 'user', user.id);
    if (purpose === 'verify') sendWelcomeEmail(user, true).catch(() => {});

    res.json({
      ok: true,
      user: { id: user.id, email: user.email, role: user.role },
      token: access,
      refresh
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- REFRESH / ME / LOGOUT / FORGOT ----------
app.post('/api/auth/refresh', async (req, res) => {
  try {
    const { refresh } = req.body;
    if (!refresh) return res.status(400).json({ error: 'Refresh token required' });
    const tokenHash = hashToken(refresh);

    const rtRes = await query(
      `SELECT * FROM refresh_tokens WHERE token_hash=$1 AND revoked=false AND expires_at > NOW()`,
      [tokenHash]
    );
    const rt = rtRes.rows[0];
    if (!rt) return res.status(401).json({ error: 'Invalid or expired refresh token' });

    await query(`UPDATE refresh_tokens SET revoked=true WHERE id=$1`, [rt.id]);

    const userRes = await query(
      `SELECT id, email, role, phone, status FROM users WHERE id=$1`,
      [rt.user_id]
    );
    const user = userRes.rows[0];
    if (!user) return res.status(401).json({ error: 'User not found' });
    if (user.status === 'suspended') return res.status(403).json({ error: 'Account suspended' });

    const { access, refresh: newRefresh } = await issueTokens(user);
    res.json({
      token: access,
      refresh: newRefresh,
      user: { id: user.id, email: user.email, role: user.role, phone: user.phone }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/auth/me', auth, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, email, role, phone, email_verified, phone_verified, status FROM users WHERE id=$1`,
      [req.user.userId]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'User not found' });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/logout', auth, async (req, res) => {
  try {
    const { refresh } = req.body || {};
    if (refresh) {
      await query(
        `UPDATE refresh_tokens SET revoked=true WHERE token_hash=$1 AND user_id=$2`,
        [hashToken(refresh), req.user.userId]
      );
    }
    await audit(req.user.userId, req.user.role, 'logout', 'user', req.user.userId);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- MOBILE OTP VERIFICATION ----------
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (/^\d{10}$/.test(digits)) return '+91' + digits;
  if (/^91\d{10}$/.test(digits)) return '+' + digits;
  return digits;
}

app.post('/api/auth/phone/send', auth, async (req, res) => {
  try {
    if (!rateLimit(`phone_send:${req.user.userId}`, 5, 600)) {
      return res.status(429).json({ error: 'Too many mobile OTP requests. Please wait.' });
    }
    const normPhone = normalizePhone(req.body?.phone);
    if (!/^\+\d{10,15}$/.test(normPhone)) {
      return res.status(400).json({ error: 'Enter a valid 10-digit or E.164 mobile number' });
    }

    const last = await query(
      `SELECT created_at FROM otp_codes WHERE phone=$1 AND channel='sms' ORDER BY created_at DESC LIMIT 1`,
      [normPhone]
    );
    if (last.rows[0]) {
      const elapsedSec = (Date.now() - new Date(last.rows[0].created_at).getTime()) / 1000;
      if (elapsedSec < 45) {
        const wait = Math.ceil(45 - elapsedSec);
        return res.status(429).json({ error: `Please wait ${wait}s before resending SMS OTP`, wait });
      }
    }

    const code = generateOtp();
    await query(
      `INSERT INTO otp_codes (email, code, purpose, expires_at, channel, phone)
       VALUES ($1,$2,'phone_verify', NOW() + INTERVAL '10 minutes', 'sms', $3)`,
      [req.user.email || 'user', code, normPhone]
    );

    const smsEnabled = process.env.SMS_ENABLED === 'true';
    if (smsEnabled && process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER) {
      const authStr = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
      await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${authStr}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          From: process.env.TWILIO_PHONE_NUMBER,
          To: normPhone,
          Body: `Your BookMyGuard verification code is ${code}. Valid for 10 minutes.`
        })
      });
    } else if (smsEnabled && process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID) {
      await fetch('https://control.msg91.com/api/v5/otp', {
        method: 'POST',
        headers: { 'authkey': process.env.MSG91_AUTH_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: process.env.MSG91_TEMPLATE_ID,
          mobile: normPhone.replace('+', ''),
          otp: code
        })
      });
    } else {
      console.log(`[SMS SKIPPED — Demo Mode] phone=${normPhone} | code=${code}`);
    }

    res.json({
      ok: true,
      phone: normPhone,
      dev_code: smsEnabled ? undefined : code
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/phone/verify', auth, async (req, res) => {
  try {
    const normPhone = normalizePhone(req.body?.phone);
    const normCode = String(req.body?.code || '').trim();
    if (!normPhone || !normCode) return res.status(400).json({ error: 'Phone and code required' });

    const result = await query(
      `SELECT * FROM otp_codes WHERE phone=$1 AND channel='sms' AND purpose='phone_verify' AND used=false AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [normPhone]
    );
    const otp = result.rows[0];
    if (!otp) return res.status(400).json({ error: 'Invalid or expired mobile OTP' });
    if (otp.attempts >= 5) {
      await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [otp.id]);
      return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
    }
    if (otp.code !== normCode) {
      await query(`UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1`, [otp.id]);
      return res.status(400).json({ error: 'Invalid mobile OTP code' });
    }

    await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [otp.id]);
    await query(`UPDATE users SET phone=$1, phone_verified=true WHERE id=$2`, [normPhone, req.user.userId]);
    await audit(req.user.userId, req.user.role, 'phone_verified', 'user', req.user.userId, { phone: normPhone });
    res.json({ ok: true, phone: normPhone, phone_verified: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- RAZORPAY PAYMENT GATEWAY (DEMO + LIVE) ----------
app.post('/api/payments/razorpay/order', auth, requireRole('customer'), async (req, res) => {
  try {
    const { booking_id, amount: rawAmount } = req.body || {};
    let amountInr = Number(rawAmount || 0);
    let receipt = 'bmg_shop_' + Date.now();
    let booking = null;

    if (booking_id) {
      const bRes = await query(`SELECT * FROM bookings WHERE id=$1 AND customer_id=$2`, [booking_id, req.user.userId]);
      booking = bRes.rows[0];
      if (!booking) return res.status(404).json({ error: 'Booking not found' });
      amountInr = Number(booking.price_total || 0);
      receipt = booking.booking_ref;
    }

    if (!amountInr || amountInr <= 0) return res.status(400).json({ error: 'Invalid payment amount' });
    const amountPaise = Math.round(amountInr * 100);
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (keyId && keySecret) {
      const authStr = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: { 'Authorization': `Basic ${authStr}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt })
      });
      const rzpData = await rzpRes.json();
      if (!rzpRes.ok) return res.status(502).json({ error: rzpData.error?.description || 'Razorpay order failed' });
      return res.json({
        demo: false,
        key_id: keyId,
        order_id: rzpData.id,
        amount: rzpData.amount,
        currency: rzpData.currency,
        receipt
      });
    }

    res.json({
      demo: true,
      key_id: 'rzp_test_demo',
      order_id: 'order_demo_' + Date.now(),
      amount: amountPaise,
      currency: 'INR',
      receipt
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/payments/razorpay/verify', auth, requireRole('customer'), async (req, res) => {
  try {
    const { booking_id, razorpay_order_id, razorpay_payment_id, razorpay_signature, demo } = req.body || {};
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (process.env.RAZORPAY_KEY_ID && keySecret) {
      const expected = crypto
        .createHmac('sha256', keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');
      if (expected !== razorpay_signature) {
        await audit(req.user.userId, 'customer', 'payment_signature_failed', 'booking', booking_id || null);
        return res.status(400).json({ error: 'Payment signature verification failed' });
      }
    } else if (!demo) {
      return res.status(400).json({ error: 'Live Razorpay keys not configured' });
    }

    const paymentId = razorpay_payment_id || ('pay_demo_' + Date.now());
    if (booking_id) {
      const upd = await query(
        `UPDATE bookings SET payment_status='paid', updated_at=NOW()
         WHERE id=$1 AND customer_id=$2 RETURNING *`,
        [booking_id, req.user.userId]
      );
      if (!upd.rows[0]) return res.status(404).json({ error: 'Booking not found' });
      await addEvent(booking_id, 'payment_paid', req.user.userId, 'customer', { payment_id: paymentId, demo: !!demo });
      await audit(req.user.userId, 'customer', 'payment_verified', 'booking', booking_id, { payment_id: paymentId, demo: !!demo });

      const uRes = await query(`SELECT email FROM users WHERE id=$1`, [req.user.userId]);
      if (uRes.rows[0]?.email) {
        const b = upd.rows[0];
        sendEmail(uRes.rows[0].email, `Payment Receipt — ${b.booking_ref}`, emailLayout({
          title: 'Payment Confirmed',
          subtitle: `Thank you! Your payment for ${b.booking_ref} has been verified.`,
          badge: demo ? 'DEMO PAID' : 'PAID',
          badgeBg: '#ECFDF5',
          badgeColor: '#047857',
          bodyHtml: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:16px;">
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Booking Ref</td><td align="right" style="font-weight:800;">${b.booking_ref}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Payment ID</td><td align="right" style="font-family:monospace;font-size:12px;">${paymentId}</td></tr>
            <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Amount Paid</td><td align="right" style="font-size:16px;font-weight:800;color:#047857;">₹${b.price_total}</td></tr>
          </table>`,
          ctaText: 'View Booking',
          ctaUrl: `${APP_URL}/customer.html`
        })).catch(() => {});
      }
    }

    res.json({ ok: true, payment_status: 'paid', payment_id: paymentId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/forgot/send', async (req, res) => {
  try {
    if (!rateLimit(`forgot_send:${req.ip}`, 5, 600)) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }
    const normEmail = String(req.body.email || '').trim().toLowerCase();
    if (normEmail) {
      const userRes = await query(`SELECT id FROM users WHERE email=$1`, [normEmail]);
      if (userRes.rows[0]) {
        const code = generateOtp();
        await query(
          `INSERT INTO otp_codes (email, code, purpose, expires_at, channel)
           VALUES ($1,$2,'reset', NOW() + INTERVAL '10 minutes', 'email')`,
          [normEmail, code]
        );
        await sendOtpEmail(normEmail, code, 'reset');
      }
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/forgot/reset', async (req, res) => {
  try {
    const { email, code, newPassword } = req.body;
    const normEmail = String(email || '').trim().toLowerCase();
    const normCode = String(code || '').trim();
    if (!normEmail || !normCode || !newPassword) return res.status(400).json({ error: 'Missing fields' });
    if (newPassword.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    const otpRes = await query(
      `SELECT * FROM otp_codes WHERE email=$1 AND purpose='reset' AND used=false AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [normEmail]
    );
    const otp = otpRes.rows[0];
    if (!otp) return res.status(400).json({ error: 'Invalid or expired code' });
    if (otp.attempts >= 5) {
      await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [otp.id]);
      return res.status(429).json({ error: 'Too many failed attempts. Request a new code.' });
    }
    if (otp.code !== normCode) {
      await query(`UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1`, [otp.id]);
      return res.status(400).json({ error: 'Invalid code' });
    }

    await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [otp.id]);
    const hash = await bcrypt.hash(newPassword, 10);
    const userRes = await query(
      `UPDATE users SET password_hash=$1 WHERE email=$2 RETURNING id`,
      [hash, normEmail]
    );
    if (userRes.rows[0]) {
      await query(`UPDATE refresh_tokens SET revoked=true WHERE user_id=$1`, [userRes.rows[0].id]);
      await audit(userRes.rows[0].id, 'user', 'password_reset', 'user', userRes.rows[0].id);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- PASSWORD RESET ----------
app.post('/api/auth/password/reset', async (req, res) => {
  try {
    const { email, code, new_password } = req.body;
    if (!email || !code || !new_password) return res.status(400).json({ error: 'Missing fields' });
    if (new_password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    const result = await query(
      `SELECT * FROM otp_codes WHERE email=$1 AND code=$2 AND purpose='reset' AND used=false AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [email, code]
    );
    if (!result.rows[0]) return res.status(400).json({ error: 'Invalid or expired code' });

    const hash = await bcrypt.hash(new_password, 10);
    await query(`UPDATE users SET password_hash=$1 WHERE email=$2`, [hash, email]);
    await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [result.rows[0].id]);
    await audit(null, 'system', 'password_reset', 'user', null, { email });

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// AGENCY
// ============================================================
app.post('/api/agencies/onboard', auth, requireRole('agency'), async (req, res) => {
  try {
    const {
      name, psara_licence_number, issuing_authority, permitted_territory,
      licence_valid_until, service_categories, coverage_areas
    } = req.body;
    if (!name || !psara_licence_number) {
      return res.status(400).json({ error: 'Agency name and PSARA licence number required' });
    }
    const existing = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    if (existing.rows[0]) {
      const updated = await query(
        `UPDATE agencies SET name=$1, psara_licence_number=$2, issuing_authority=$3,
          permitted_territory=$4, licence_valid_until=$5, service_categories=$6, coverage_areas=$7
         WHERE user_id=$8 RETURNING *`,
        [name, psara_licence_number, issuing_authority, permitted_territory,
         licence_valid_until, service_categories, coverage_areas, req.user.userId]
      );
      await audit(req.user.userId, 'agency', 'update_agency', 'agency', updated.rows[0].id);
      return res.json(updated.rows[0]);
    }
    const result = await query(
      `INSERT INTO agencies (user_id, name, psara_licence_number, issuing_authority,
        permitted_territory, licence_valid_until, service_categories, coverage_areas)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user.userId, name, psara_licence_number, issuing_authority,
       permitted_territory, licence_valid_until, service_categories, coverage_areas]
    );
    await audit(req.user.userId, 'agency', 'onboard_agency', 'agency', result.rows[0].id);
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/agencies/me', auth, requireRole('agency'), async (req, res) => {
  try {
    const result = await query(`SELECT * FROM agencies WHERE user_id=$1`, [req.user.userId]);
    res.json(result.rows[0] || null);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/agencies/requests', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT * FROM agencies WHERE user_id=$1`, [req.user.userId]);
    const a = agency.rows[0];
    if (!a) return res.status(404).json({ error: 'No agency profile' });
    if (a.status !== 'verified') return res.json({ blocked: true, reason: a.status, requests: [] });
    if (a.licence_valid_until && new Date(a.licence_valid_until) < new Date())
      return res.json({ blocked: true, reason: 'Licence expired', requests: [] });

    const result = await query(
      `SELECT b.*, u.email AS customer_email
       FROM bookings b JOIN users u ON b.customer_id=u.id
       WHERE b.status IN ('matching','requested')
         AND (b.agency_id IS NULL OR b.agency_id = $1)
       ORDER BY b.created_at DESC`,
      [a.id]
    );
    res.json({ blocked: false, agency: a, requests: result.rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/agencies/bookings/:id/accept', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT * FROM agencies WHERE user_id=$1`, [req.user.userId]);
    const a = agency.rows[0];
    if (!a || a.status !== 'verified') return res.status(403).json({ error: 'Agency not verified' });
    if (a.licence_valid_until && new Date(a.licence_valid_until) < new Date())
      return res.status(403).json({ error: 'PSARA licence expired' });

    const result = await query(
      `UPDATE bookings SET agency_id=$1, status='agency_accepted', updated_at=NOW()
       WHERE id=$2 AND status IN ('matching','requested') AND (agency_id IS NULL OR agency_id=$1)
       RETURNING *`,
      [a.id, req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Booking already taken or unavailable' });
    await addEvent(req.params.id, 'agency_accepted', req.user.userId, 'agency');
    await audit(req.user.userId, 'agency', 'accept_booking', 'booking', req.params.id);
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/agencies/bookings/:id/decline', auth, requireRole('agency'), async (req, res) => {
  try {
    const { reason } = req.body;
    await addEvent(req.params.id, 'agency_declined', req.user.userId, 'agency', { reason });
    await audit(req.user.userId, 'agency', 'decline_booking', 'booking', req.params.id, { reason });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/agencies/guards', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    if (!agency.rows[0]) return res.json([]);
    const result = await query(`SELECT * FROM guards WHERE agency_id=$1 ORDER BY created_at DESC`, [agency.rows[0].id]);
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/agencies/guards', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT id, name, status FROM agencies WHERE user_id=$1`, [req.user.userId]);
    if (!agency.rows[0]) return res.status(404).json({ error: 'No agency profile' });
    const {
      name, email, phone, skills,
      id_proof_type, id_proof_number, address, experience_years, trusted_attestation
    } = req.body || {};

    const normEmail = String(email || '').trim().toLowerCase();
    if (!name || !normEmail || !phone || !id_proof_type || !id_proof_number || !address) {
      return res.status(400).json({ error: 'All guard details (name, email, phone, ID proof, address) are required' });
    }
    if (!trusted_attestation) {
      return res.status(400).json({ error: 'Please attest the Trusted Guard background check before adding' });
    }

    const result = await query(
      `INSERT INTO guards (
         agency_id, name, email, phone, skills, status,
         id_proof_type, id_proof_number, address, experience_years,
         trusted_badge, verification_status
       )
       VALUES ($1,$2,$3,$4,$5,'available',$6,$7,$8,$9,TRUE,'pending')
       RETURNING *`,
      [
        agency.rows[0].id,
        String(name).trim(),
        normEmail,
        String(phone).trim(),
        Array.isArray(skills) ? skills : [],
        String(id_proof_type).trim(),
        String(id_proof_number).trim(),
        String(address).trim(),
        Number(experience_years || 0)
      ]
    );
    const guard = result.rows[0];
    await audit(req.user.userId, 'agency', 'add_guard', 'guard', guard.id, {
      email: normEmail, id_proof_type, trusted_badge: true
    });

    // Notify admins to recheck guard details and issue login credentials
    const admins = await query(`SELECT email FROM users WHERE role='admin' AND email IS NOT NULL`);
    for (const adm of admins.rows) {
      sendEmail(adm.email, `New Guard Added for Recheck — ${guard.name} (${agency.rows[0].name})`, emailLayout({
        title: 'New Guard Pending Admin Verification',
        subtitle: `${agency.rows[0].name} submitted a new Trusted Guard. Please recheck details and issue login credentials.`,
        badge: 'GUARD VERIFY',
        badgeBg: '#FEF3C7',
        badgeColor: '#B45309',
        bodyHtml: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:16px;">
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Guard Name</td><td align="right" style="font-weight:700;">${guard.name}</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Email</td><td align="right" style="font-weight:600;">${normEmail}</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Phone</td><td align="right" style="font-weight:600;">${guard.phone}</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">ID Proof</td><td align="right" style="font-weight:600;">${guard.id_proof_type}: ${guard.id_proof_number}</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Experience</td><td align="right" style="font-weight:600;">${guard.experience_years} yrs</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Trusted Badge</td><td align="right" style="font-weight:700;color:#047857;">Agency Attested ✓</td></tr>
        </table>`,
        ctaText: 'Review & Issue Credentials in Admin',
        ctaUrl: `${APP_URL}/admin.html`
      })).catch(() => {});
    }

    res.json(guard);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/agencies/bookings/:id/assign', auth, requireRole('agency'), async (req, res) => {
  try {
    const { guard_id } = req.body;
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    const a = agency.rows[0];
    if (!a) return res.status(404).json({ error: 'No agency' });
    const guard = await query(`SELECT * FROM guards WHERE id=$1 AND agency_id=$2`, [guard_id, a.id]);
    if (!guard.rows[0]) return res.status(404).json({ error: 'Guard not in your agency' });
    if (guard.rows[0].status === 'on_duty')
      return res.status(400).json({ error: 'Guard is already on duty' });
    if (guard.rows[0].verification_status === 'rejected')
      return res.status(400).json({ error: 'Guard verification was rejected by admin' });

    const result = await query(
      `UPDATE bookings SET guard_id=$1, status='guard_assigned', updated_at=NOW()
       WHERE id=$2 AND agency_id=$3 RETURNING *`,
      [guard_id, req.params.id, a.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Booking not found for your agency' });
    await addEvent(req.params.id, 'guard_assigned', req.user.userId, 'agency', { guard_id, guard_name: guard.rows[0].name });
    await audit(req.user.userId, 'agency', 'assign_guard', 'booking', req.params.id, { guard_id });
    if (guard.rows[0].user_id) {
      const gu = await query(`SELECT email FROM users WHERE id=$1`, [guard.rows[0].user_id]);
      if (gu.rows[0]?.email) {
        const b = result.rows[0];
        sendEmail(gu.rows[0].email, `Job Assigned — ${b.booking_ref} (Acknowledge within 2 min)`, emailLayout({
          title: 'You Have Been Assigned a Duty',
          subtitle: 'Open your Guard Dashboard within 2 minutes to accept and generate the arrival code.',
          badge: 'ACTION REQUIRED',
          badgeBg: '#FEF2F2',
          badgeColor: '#B91C1C',
          bodyHtml: `<p style="font-size:14px;color:#374151;"><b>Booking:</b> ${b.booking_ref}<br><b>Service:</b> ${b.service_type}<br><b>Location:</b> ${b.location}</p>`,
          ctaText: 'Accept Job Now',
          ctaUrl: `${APP_URL}/guard.html`
        })).catch(() => {});
      }
    }
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/agencies/bookings/:id/replace', auth, requireRole('agency'), async (req, res) => {
  try {
    const { new_guard_id, reason } = req.body;
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    const a = agency.rows[0];
    const guard = await query(`SELECT * FROM guards WHERE id=$1 AND agency_id=$2`, [new_guard_id, a.id]);
    if (!guard.rows[0]) return res.status(404).json({ error: 'Guard not found' });

    const old = await query(`SELECT guard_id FROM bookings WHERE id=$1 AND agency_id=$2`, [req.params.id, a.id]);
    if (!old.rows[0]) return res.status(404).json({ error: 'Booking not found' });

    const result = await query(
      `UPDATE bookings SET guard_id=$1, status='guard_assigned', updated_at=NOW()
       WHERE id=$2 RETURNING *`,
      [new_guard_id, req.params.id]
    );
    await addEvent(req.params.id, 'guard_replaced', req.user.userId, 'agency', {
      old_guard_id: old.rows[0].guard_id,
      new_guard_id,
      new_guard_name: guard.rows[0].name,
      reason: reason || 'Replacement requested'
    });
    await audit(req.user.userId, 'agency', 'replace_guard', 'booking', req.params.id, { new_guard_id, reason });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// BOOKINGS (Customer + shared)
// ============================================================
app.post('/api/bookings', auth, requireRole('customer'), async (req, res) => {
  try {
    const { service_type, location, lat, lng, scheduled_at, duration_hours, guard_count, notes, guard_pref, destination } = req.body;
    if (!service_type || !location || !scheduled_at)
      return res.status(400).json({ error: 'Service, location and schedule required' });

    const ref = 'BMG-' + Date.now().toString().slice(-8);
    const baseRates = { event: 1200, personal: 900, corporate: 1100, society: 800, instant: 1500 };
    const hourly = baseRates[service_type] || 1000;
    const total = hourly * (duration_hours || 4) * (guard_count || 1);
    const bmgFee = Math.round(total * 0.12);
    const agencyPayable = total - bmgFee;

    const result = await query(
      `INSERT INTO bookings (booking_ref, customer_id, service_type, location, scheduled_at,
        duration_hours, guard_count, status, price_total, bmg_fee, agency_payable)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'matching',$8,$9,$10) RETURNING *`,
      [ref, req.user.userId, service_type, location, scheduled_at,
       duration_hours || 4, guard_count || 1, total, bmgFee, agencyPayable]
    );
    const booking = result.rows[0];
    await addEvent(booking.id, 'requested', req.user.userId, 'customer');
    await addEvent(booking.id, 'matching', null, 'system');
    await audit(req.user.userId, 'customer', 'create_booking', 'booking', booking.id, { total });

    const user = await query(`SELECT email FROM users WHERE id=$1`, [req.user.userId]);
    const custHtml = emailLayout({
      title: `Booking Request Received — ${ref}`,
      subtitle: 'We are matching your request with PSARA-verified agencies and nearby guards.',
      badge: 'MATCHING',
      badgeBg: '#EFF6FF',
      badgeColor: '#1D4ED8',
      bodyHtml: `
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:16px;margin-bottom:16px;">
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Service</td><td align="right" style="font-weight:700;text-transform:uppercase;">${service_type}</td></tr>
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Location</td><td align="right" style="font-weight:600;">${location}</td></tr>
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Duration &amp; Guards</td><td align="right" style="font-weight:600;">${duration_hours || 4}h · ${guard_count || 1} guard(s)</td></tr>
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Estimated Total</td><td align="right" style="font-size:16px;font-weight:800;color:#FF6A00;">₹${total}</td></tr>
        </table>
        <div style="font-size:12px;color:#6B7280;text-align:center;">
          <b>Requested ✓</b> &nbsp;→&nbsp; <b style="color:#1D4ED8;">Matching ●</b> &nbsp;→&nbsp; Guard Assigned &nbsp;→&nbsp; Confirmed
        </div>`,
      ctaText: 'Track Booking Status',
      ctaUrl: `${APP_URL}/customer.html`
    });
    sendEmail(user.rows[0].email, `BookMyGuard request received — ${ref}`, custHtml).catch(() => {});
    notifyNearbyGuardsAndAgencies(booking).catch(() => {});

    res.json(booking);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/bookings', auth, async (req, res) => {
  try {
    let result;
    if (req.user.role === 'customer') {
      result = await query(
        `SELECT b.*, a.name AS agency_name, g.name AS guard_name
         FROM bookings b
         LEFT JOIN agencies a ON b.agency_id=a.id
         LEFT JOIN guards g ON b.guard_id=g.id
         WHERE b.customer_id=$1 ORDER BY b.created_at DESC`,
        [req.user.userId]
      );
    } else if (req.user.role === 'agency') {
      const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
      result = await query(
        `SELECT b.*, g.name AS guard_name FROM bookings b
         LEFT JOIN guards g ON b.guard_id=g.id
         WHERE b.agency_id=$1 ORDER BY b.created_at DESC`,
        [agency.rows[0]?.id || 0]
      );
    } else if (req.user.role === 'guard') {
      result = await query(
        `SELECT b.*, u.email AS customer_email
         FROM bookings b
         JOIN guards g ON b.guard_id=g.id
         JOIN users u ON b.customer_id=u.id
         WHERE g.user_id=$1 ORDER BY b.scheduled_at`,
        [req.user.userId]
      );
    } else if (req.user.role === 'admin') {
      result = await query(
        `SELECT b.*, u.email AS customer_email, a.name AS agency_name, g.name AS guard_name
         FROM bookings b
         LEFT JOIN users u ON b.customer_id=u.id
         LEFT JOIN agencies a ON b.agency_id=a.id
         LEFT JOIN guards g ON b.guard_id=g.id
         ORDER BY b.created_at DESC`
      );
    }
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/bookings/:id', auth, async (req, res) => {
  try {
    const result = await query(`SELECT * FROM bookings WHERE id=$1`, [req.params.id]);
    const booking = result.rows[0];
    if (!booking) return res.status(404).json({ error: 'Not found' });

    if (req.user.role === 'customer' && booking.customer_id !== req.user.userId)
      return res.status(403).json({ error: 'Forbidden' });
    if (req.user.role === 'agency') {
      const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
      if (booking.agency_id && booking.agency_id !== agency.rows[0]?.id)
        return res.status(403).json({ error: 'Forbidden' });
    }

    const events = await query(
      `SELECT * FROM booking_events WHERE booking_id=$1 ORDER BY created_at`, [req.params.id]
    );
    res.json({ booking, events: events.rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/bookings/:id/cancel', auth, async (req, res) => {
  try {
    const result = await query(`SELECT * FROM bookings WHERE id=$1`, [req.params.id]);
    const booking = result.rows[0];
    if (!booking) return res.status(404).json({ error: 'Not found' });
    if (req.user.role === 'customer' && booking.customer_id !== req.user.userId)
      return res.status(403).json({ error: 'Forbidden' });

    const hoursToStart = (new Date(booking.scheduled_at) - new Date()) / 3600000;
    let refundPct = 0;
    if (hoursToStart > 24) refundPct = 100;
    else if (hoursToStart > 12) refundPct = 50;

    const updated = await query(
      `UPDATE bookings SET status='cancelled', cancellation_reason=$1, updated_at=NOW()
       WHERE id=$2 RETURNING *`,
      [req.body.reason || 'Customer requested', req.params.id]
    );
    await addEvent(req.params.id, 'cancelled', req.user.userId, req.user.role, { refundPct, reason: req.body.reason });
    await audit(req.user.userId, req.user.role, 'cancel_booking', 'booking', req.params.id, { refundPct });
    res.json({ booking: updated.rows[0], refundPct });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/bookings/:id/sos', auth, async (req, res) => {
  try {
    const { lat, lng } = req.body || {};
    await addEvent(req.params.id, 'sos', req.user.userId, req.user.role, { lat, lng });
    await audit(req.user.userId, req.user.role, 'sos_triggered', 'booking', req.params.id, { lat, lng });
    const admins = await query(`SELECT email FROM users WHERE role='admin'`);
    for (const a of admins.rows) {
      await sendEmail(a.email, `SOS ALERT — Booking ${req.params.id}`,
        `<p>SOS triggered on booking ${req.params.id} at ${lat || 'unknown'},${lng || 'unknown'}</p>`);
    }
    res.json({ ok: true, message: 'SOS recorded. Call 112 for immediate danger.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/bookings/:id/rate', auth, requireRole('customer'), async (req, res) => {
  try {
    const stars = parseInt(req.body.stars, 10);
    const comment = req.body.comment ? String(req.body.comment).trim() : null;
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ error: 'Stars must be an integer between 1 and 5' });
    }

    const bRes = await query(`SELECT id, customer_id, status FROM bookings WHERE id=$1`, [req.params.id]);
    const booking = bRes.rows[0];
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (booking.customer_id !== req.user.userId) return res.status(403).json({ error: 'Forbidden' });
    if (booking.status !== 'completed') return res.status(400).json({ error: 'Can only rate completed bookings' });

    await query(
      `INSERT INTO ratings (booking_id, customer_id, stars, comment)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (booking_id) DO UPDATE SET stars=EXCLUDED.stars, comment=EXCLUDED.comment`,
      [booking.id, req.user.userId, stars, comment]
    );
    await audit(req.user.userId, 'customer', 'rate_booking', 'booking', booking.id, { stars });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/bookings/:id/location', auth, requireRole('guard'), async (req, res) => {
  try {
    const { lat, lng, accuracy } = req.body || {};
    if (lat == null || lng == null) return res.status(400).json({ error: 'lat and lng required' });
    await query(
      `INSERT INTO booking_locations (booking_id, guard_user_id, lat, lng, accuracy)
       VALUES ($1, $2, $3, $4, $5)`,
      [req.params.id, req.user.userId, Number(lat), Number(lng), accuracy != null ? Number(accuracy) : null]
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/bookings/:id/location', auth, async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM booking_locations WHERE booking_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [req.params.id]
    );
    res.json(result.rows[0] || null);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// GUARD
// ============================================================
app.get('/api/guards/jobs', auth, requireRole('guard'), async (req, res) => {
  try {
    const result = await query(
      `SELECT b.*, u.email AS customer_email
       FROM bookings b
       JOIN guards g ON b.guard_id=g.id
       JOIN users u ON b.customer_id=u.id
       WHERE g.user_id=$1 ORDER BY b.scheduled_at`,
      [req.user.userId]
    );
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/guards/jobs/:id/accept', auth, requireRole('guard'), async (req, res) => {
  try {
    const arrival_code = String(Math.floor(1000 + Math.random() * 9000));
    const result = await query(
      `UPDATE bookings SET status='confirmed', arrival_code=$1, updated_at=NOW()
       WHERE id=$2 AND status='guard_assigned' RETURNING *`,
      [arrival_code, req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not available' });
    await addEvent(req.params.id, 'guard_confirmed', req.user.userId, 'guard', { arrival_code });
    const cust = await query(`SELECT email FROM users WHERE id=$1`, [result.rows[0].customer_id]);
    if (cust.rows[0]?.email) {
      sendEmail(cust.rows[0].email, `Guard Confirmed — ${result.rows[0].booking_ref} (Arrival Code: ${arrival_code})`, emailLayout({
        title: 'Your Guard is Confirmed!',
        subtitle: `Share this 4-digit arrival code with your guard when they arrive for ${result.rows[0].booking_ref}.`,
        badge: 'CONFIRMED',
        badgeBg: '#ECFDF5',
        badgeColor: '#047857',
        bodyHtml: `
          <div style="background:#FFF7ED;border:2px solid #FF6A00;border-radius:14px;padding:18px;text-align:center;">
            <div style="font-size:11px;font-weight:700;color:#9A3412;letter-spacing:1px;text-transform:uppercase;">Arrival Code</div>
            <div style="font-size:36px;font-weight:900;letter-spacing:10px;color:#0D1117;font-family:'Courier New',monospace;margin-top:4px;">${arrival_code}</div>
          </div>`,
        ctaText: 'View Booking in Dashboard',
        ctaUrl: `${APP_URL}/customer.html`
      })).catch(() => {});
    }
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/guards/jobs/:id/decline', auth, requireRole('guard'), async (req, res) => {
  try {
    const { reason } = req.body;
    await addEvent(req.params.id, 'guard_declined', req.user.userId, 'guard', { reason });
    await audit(req.user.userId, 'guard', 'decline_job', 'booking', req.params.id, { reason });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/guards/jobs/:id/checkin', auth, requireRole('guard'), async (req, res) => {
  try {
    const { lat, lng, code } = req.body;
    const result = await query(
      `UPDATE bookings SET status='in_progress', updated_at=NOW()
       WHERE id=$1 AND status='confirmed' RETURNING *`, [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not ready for check-in' });
    await addEvent(req.params.id, 'checkin', req.user.userId, 'guard', { lat, lng, code });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/guards/jobs/:id/checkout', auth, requireRole('guard'), async (req, res) => {
  try {
    const result = await query(
      `UPDATE bookings SET status='completed', updated_at=NOW()
       WHERE id=$1 AND status='in_progress' RETURNING *`, [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not in progress' });
    await addEvent(req.params.id, 'checkout', req.user.userId, 'guard');
    await audit(req.user.userId, 'guard', 'checkout', 'booking', req.params.id);
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/guards/jobs/:id/incident', auth, requireRole('guard'), async (req, res) => {
  try {
    const { description } = req.body;
    await addEvent(req.params.id, 'incident', req.user.userId, 'guard', { description });
    await audit(req.user.userId, 'guard', 'incident_report', 'booking', req.params.id, { description });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// ADMIN
// ============================================================
app.get('/api/admin/exceptions', auth, requireRole('admin'), async (req, res) => {
  try {
    const staleMatching = await query(
      `SELECT * FROM bookings WHERE status='matching' AND created_at < NOW() - INTERVAL '10 minutes'`
    );
    const staleAssigned = await query(
      `SELECT * FROM bookings WHERE status='guard_assigned' AND updated_at < NOW() - INTERVAL '2 minutes'`
    );
    const sosEvents = await query(
      `SELECT e.*, b.booking_ref FROM booking_events e
       JOIN bookings b ON e.booking_id=b.id
       WHERE e.event_type='sos' AND e.created_at > NOW() - INTERVAL '24 hours'
       ORDER BY e.created_at DESC`
    );
    res.json({
      staleMatching: staleMatching.rows,
      staleAssigned: staleAssigned.rows,
      sosEvents: sosEvents.rows
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/agencies', auth, requireRole('admin'), async (req, res) => {
  try {
    const result = await query(
      `SELECT a.*, u.email FROM agencies a JOIN users u ON a.user_id=u.id ORDER BY a.created_at DESC`
    );
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/agencies/:id/verify', auth, requireRole('admin'), async (req, res) => {
  try {
    const { status, reason } = req.body;
    const result = await query(
      `UPDATE agencies SET status=$1, rejection_reason=$2 WHERE id=$3 RETURNING *`,
      [status, reason || null, req.params.id]
    );
    await audit(req.user.userId, 'admin', 'verify_agency', 'agency', req.params.id, { status, reason });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/bookings/:id/override', auth, requireRole('admin'), async (req, res) => {
  try {
    const { status, reason } = req.body;
    const result = await query(
      `UPDATE bookings SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *`,
      [status, req.params.id]
    );
    await addEvent(req.params.id, 'admin_override', req.user.userId, 'admin', { status, reason });
    await audit(req.user.userId, 'admin', 'override_booking', 'booking', req.params.id, { status, reason });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/audit', auth, requireRole('admin'), async (req, res) => {
  try {
    const result = await query(`SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 100`);
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- ADMIN: USERS & ROLES ----------
app.get('/api/admin/users', auth, requireRole('admin'), async (req, res) => {
  try {
    const result = await query(
      `SELECT id, email, role, phone, name, avatar_url, email_verified, auth_provider, created_at
       FROM users ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users', auth, requireRole('admin'), async (req, res) => {
  try {
    const { email, password, role, phone, name } = req.body;
    if (!email || !password || !role) return res.status(400).json({ error: 'Missing fields' });
    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (email, password_hash, role, phone, name, auth_provider, email_verified)
       VALUES ($1,$2,$3,$4,$5,'local',TRUE)
       RETURNING id, email, role, phone, name`,
      [email, hash, role, phone || null, name || null]
    );
    await audit(req.user.userId, 'admin', 'create_user', 'user', result.rows[0].id, { role });
    res.json(result.rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email exists' });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/users/:id/role', auth, requireRole('admin'), async (req, res) => {
  try {
    const { role, reason } = req.body;
    if (!['customer', 'agency', 'guard', 'admin'].includes(role))
      return res.status(400).json({ error: 'Invalid role' });
    const result = await query(
      `UPDATE users SET role=$1 WHERE id=$2 RETURNING id, email, role`,
      [role, req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'User not found' });
    await audit(req.user.userId, 'admin', 'change_user_role', 'user', req.params.id, { role, reason });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- ADMIN: GUARDS ROSTER ----------
app.get('/api/admin/guards', auth, requireRole('admin'), async (req, res) => {
  try {
    const result = await query(
      `SELECT g.*, a.name AS agency_name, u.email AS user_email
       FROM guards g
       LEFT JOIN agencies a ON g.agency_id = a.id
       LEFT JOIN users u ON g.user_id = u.id
       ORDER BY g.created_at DESC`
    );
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/guards/:id/approve', auth, requireRole('admin'), async (req, res) => {
  try {
    const { action = 'approve', username_email, temp_password, reason } = req.body || {};
    const gRes = await query(
      `SELECT g.*, a.name AS agency_name FROM guards g LEFT JOIN agencies a ON g.agency_id=a.id WHERE g.id=$1`,
      [req.params.id]
    );
    const guard = gRes.rows[0];
    if (!guard) return res.status(404).json({ error: 'Guard not found' });

    if (action === 'reject') {
      const rej = await query(
        `UPDATE guards SET verification_status='rejected', rejection_reason=$1, verified_by=$2, verified_at=NOW()
         WHERE id=$3 RETURNING *`,
        [reason || 'Details did not pass verification', req.user.userId, guard.id]
      );
      await audit(req.user.userId, 'admin', 'reject_guard', 'guard', guard.id, { reason });
      return res.json({ ok: true, guard: rej.rows[0] });
    }

    const normEmail = String(username_email || guard.email || '').trim().toLowerCase();
    if (!normEmail || !normEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid guard email (username) is required to issue credentials' });
    }

    const plainPassword = (temp_password && String(temp_password).trim().length >= 8)
      ? String(temp_password).trim()
      : 'BMG@' + crypto.randomBytes(4).toString('hex');
    const hash = await bcrypt.hash(plainPassword, 10);

    // Create or update guard's user account
    let userId = guard.user_id;
    const existingUser = await query(`SELECT id FROM users WHERE email=$1`, [normEmail]);
    if (existingUser.rows[0]) {
      userId = existingUser.rows[0].id;
      await query(
        `UPDATE users SET password_hash=$1, role='guard', status='active', email_verified=true, phone=COALESCE(phone,$2), name=COALESCE(name,$3)
         WHERE id=$4`,
        [hash, guard.phone, guard.name, userId]
      );
    } else {
      const newUser = await query(
        `INSERT INTO users (email, password_hash, role, phone, name, auth_provider, status, email_verified, consent_at)
         VALUES ($1,$2,'guard',$3,$4,'local','active',true,NOW()) RETURNING id`,
        [normEmail, hash, guard.phone || null, guard.name]
      );
      userId = newUser.rows[0].id;
    }

    const updGuard = await query(
      `UPDATE guards SET user_id=$1, email=$2, verification_status='approved', trusted_badge=true, verified_by=$3, verified_at=NOW()
       WHERE id=$4 RETURNING *`,
      [userId, normEmail, req.user.userId, guard.id]
    );
    await audit(req.user.userId, 'admin', 'approve_guard_issue_credentials', 'guard', guard.id, { email: normEmail });

    // 1. Send credentials to Guard's email
    const guardHtml = emailLayout({
      title: 'Your BookMyGuard Guard Account is Ready!',
      subtitle: `Welcome ${guard.name}! Your profile with ${guard.agency_name || 'your agency'} is verified with a Trusted Guard Badge.`,
      badge: 'TRUSTED GUARD ✓',
      badgeBg: '#ECFDF5',
      badgeColor: '#047857',
      bodyHtml: `
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#FFF7ED;border:1px solid #FDBA74;border-radius:12px;padding:16px;margin-bottom:16px;">
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Portal URL</td><td align="right" style="font-weight:700;">${APP_URL}/guard.html</td></tr>
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Username (Email)</td><td align="right" style="font-weight:800;color:#0D1117;">${normEmail}</td></tr>
          <tr><td style="padding:5px 0;font-size:13px;color:#6B7280;">Temporary Password</td><td align="right" style="font-family:monospace;font-size:15px;font-weight:800;color:#C2410C;">${plainPassword}</td></tr>
        </table>
        <p style="font-size:13px;color:#6B7280;margin:0;">Please log in and change your password using "Forgot password" on the home page for security.</p>`,
      ctaText: 'Open Guard Portal',
      ctaUrl: `${APP_URL}/guard.html`
    });
    await sendEmail(normEmail, 'Your BookMyGuard Guard Login Credentials', guardHtml);

    // 2. Send confirmation copy to Admin emails
    const admins = await query(`SELECT email FROM users WHERE role='admin' AND email IS NOT NULL`);
    const adminEmails = new Set(admins.rows.map(r => r.email));
    if (req.user.email) adminEmails.add(req.user.email);
    for (const admEmail of adminEmails) {
      await sendEmail(admEmail, `Guard Credentials Issued — ${guard.name}`, emailLayout({
        title: 'Guard Verified & Credentials Dispatched',
        subtitle: `Credentials for ${guard.name} (${guard.agency_name || 'Agency'}) have been sent to ${normEmail}.`,
        badge: 'ADMIN COPY',
        badgeBg: '#EFF6FF',
        badgeColor: '#1D4ED8',
        bodyHtml: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:16px;">
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Guard</td><td align="right" style="font-weight:700;">${guard.name}</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Username</td><td align="right" style="font-weight:700;">${normEmail}</td></tr>
          <tr><td style="padding:4px 0;color:#6B7280;font-size:13px;">Temp Password</td><td align="right" style="font-family:monospace;font-weight:700;">${plainPassword}</td></tr>
        </table>`,
        ctaText: 'Open Admin Portal',
        ctaUrl: `${APP_URL}/admin.html`
      }));
    }

    res.json({
      ok: true,
      guard: updGuard.rows[0],
      credentials: { email: normEmail, temp_password: plainPassword }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- ADMIN: SETTLEMENTS & CONFIG ----------
app.post('/api/admin/settlements/:bookingId/record', auth, requireRole('admin'), async (req, res) => {
  try {
    const { reference } = req.body || {};
    const bRes = await query(`SELECT * FROM bookings WHERE id=$1`, [req.params.bookingId]);
    const b = bRes.rows[0];
    if (!b) return res.status(404).json({ error: 'Booking not found' });

    await query(
      `INSERT INTO settlements (booking_id, gross_amount, bmg_fee, agency_payable, status, paid_at, reference, recorded_by)
       VALUES ($1, $2, $3, $4, 'paid', NOW(), $5, $6)
       ON CONFLICT (booking_id) DO UPDATE
         SET status='paid', paid_at=NOW(), reference=EXCLUDED.reference, recorded_by=EXCLUDED.recorded_by`,
      [b.id, b.price_total || 0, b.bmg_fee || 0, b.agency_payable || 0, reference || null, req.user.userId]
    );
    await audit(req.user.userId, 'admin', 'record_settlement', 'booking', b.id, { reference });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/config', auth, requireRole('admin'), async (req, res) => {
  try {
    const entries = Object.entries(req.body || {});
    for (const [key, value] of entries) {
      await query(
        `INSERT INTO app_config (key, value, updated_by, updated_at)
         VALUES ($1, $2::jsonb, $3, NOW())
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
        [key, JSON.stringify(value), req.user.userId]
      );
    }
    await audit(req.user.userId, 'admin', 'update_config', 'app_config', null, { keys: entries.map(([k]) => k) });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// TIMERS
// ============================================================
setInterval(async () => {
  try {
    await query(
      `UPDATE bookings SET status='matching_expired', updated_at=NOW()
       WHERE status='matching' AND created_at < NOW() - INTERVAL '10 minutes'`
    );
    await query(
      `UPDATE bookings SET status='guard_ack_timeout', updated_at=NOW()
       WHERE status='guard_assigned' AND updated_at < NOW() - INTERVAL '2 minutes'`
    );
  } catch (e) { console.error('Timer error:', e.message); }
}, 30000);

// ---------- START ----------
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`BookMyGuard running on port ${PORT}`));