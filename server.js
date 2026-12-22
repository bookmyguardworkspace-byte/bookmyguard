require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost')
    ? { rejectUnauthorized: false }
    : false
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const BREVO_ENABLED = process.env.BREVO_ENABLED === 'true';

app.use(cors());
app.use(express.json());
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

// ---------- BREVO EMAIL (PAUSED BY DEFAULT) ----------
async function sendEmail(to, subject, html) {
  if (!BREVO_ENABLED) {
    console.log(`[EMAIL PAUSED] to=${to} | subject=${subject}`);
    return { paused: true };
  }
  if (!process.env.BREVO_API_KEY) {
    console.log(`[EMAIL SKIPPED — no API key] to=${to} | subject=${subject}`);
    return { skipped: true };
  }
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      sender: {
        name: process.env.BREVO_SENDER_NAME || 'BookMyGuard',
        email: process.env.BREVO_SENDER_EMAIL
      },
      to: [{ email: to }],
      subject,
      htmlContent: html
    })
  });
  if (!res.ok) {
    console.error('Brevo error:', await res.text());
    return { error: true };
  }
  return { sent: true };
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

// ---------- HEALTH ----------
app.get('/health', (req, res) => res.json({ status: 'ok', time: new Date() }));
app.get('/health/email', (req, res) => res.json({
  brevo_enabled: BREVO_ENABLED,
  api_key_set: !!process.env.BREVO_API_KEY,
  sender_set: !!process.env.BREVO_SENDER_EMAIL
}));

// ============================================================
// AUTH
// ============================================================
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, phone } = req.body;
    const role = 'customer';
    if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (email, password_hash, role, phone) VALUES ($1,$2,$3,$4)
       RETURNING id, email, role, phone`,
      [email, hash, role, phone]
    );
    const user = result.rows[0];
    const token = jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
    await audit(user.id, user.role, 'register', 'user', user.id);
    res.json({ user, token });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email already registered' });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const result = await query(`SELECT * FROM users WHERE email=$1`, [email]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash)))
      return res.status(401).json({ error: 'Invalid email or password' });
    const token = jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ user: { id: user.id, email: user.email, role: user.role }, token });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/otp/send', async (req, res) => {
  try {
    const { email } = req.body;
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    await query(
      `INSERT INTO otp_codes (email, code, purpose, expires_at)
       VALUES ($1,$2,'verify', NOW() + INTERVAL '10 minutes')`,
      [email, code]
    );
    await sendEmail(email, 'Your BookMyGuard OTP',
      `<p>Your verification code is <b>${code}</b>. Valid for 10 minutes.</p>`);
    res.json({ ok: true, dev_code: BREVO_ENABLED ? undefined : code });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/otp/verify', async (req, res) => {
  try {
    const { email, code } = req.body;
    const result = await query(
      `SELECT * FROM otp_codes WHERE email=$1 AND code=$2 AND used=false AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [email, code]
    );
    if (!result.rows[0]) return res.status(400).json({ error: 'Invalid or expired OTP' });
    await query(`UPDATE otp_codes SET used=true WHERE id=$1`, [result.rows[0].id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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

    // Eligible agencies see matching/requested bookings (excluding already accepted by others)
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
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    if (!agency.rows[0]) return res.status(404).json({ error: 'No agency profile' });
    const { name, phone, skills } = req.body;
    if (!name) return res.status(400).json({ error: 'Guard name required' });
    const result = await query(
      `INSERT INTO guards (agency_id, name, phone, skills, status)
       VALUES ($1,$2,$3,$4,'available') RETURNING *`,
      [agency.rows[0].id, name, phone || null, skills || []]
    );
    await audit(req.user.userId, 'agency', 'add_guard', 'guard', result.rows[0].id);
    res.json(result.rows[0]);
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

    const result = await query(
      `UPDATE bookings SET guard_id=$1, status='guard_assigned', updated_at=NOW()
       WHERE id=$2 AND agency_id=$3 RETURNING *`,
      [guard_id, req.params.id, a.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Booking not found for your agency' });
    await addEvent(req.params.id, 'guard_assigned', req.user.userId, 'agency', { guard_id, guard_name: guard.rows[0].name });
    await audit(req.user.userId, 'agency', 'assign_guard', 'booking', req.params.id, { guard_id });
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
// include lat, lng, notes, guard_pref, destination in INSERT columns
    if (!service_type || !location || !scheduled_at)
      return res.status(400).json({ error: 'Service, location and schedule required' });

    const ref = 'BMG-' + Date.now().toString().slice(-8);
    // Simple transparent price calculation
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
    await sendEmail(user.rows[0].email, `BookMyGuard request received — ${ref}`,
      `<p>Your booking request <b>${ref}</b> for ${service_type} is now matching with verified agencies.</p>`);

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
    const result = await query(
      `UPDATE bookings SET status='confirmed', updated_at=NOW()
       WHERE id=$1 AND status='guard_assigned' RETURNING *`, [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not available' });
    await addEvent(req.params.id, 'guard_confirmed', req.user.userId, 'guard');
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/guards/jobs/:id/decline', auth, requireRole('guard'), async (req, res) => {
  try {
    const { reason } = req.body;
    await addEvent(req.params.id, 'guard_declined', req.user.userId, 'guard', { reason });
    // Alert agency for replacement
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
      `SELECT id, email, role, phone, created_at FROM users ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users', auth, requireRole('admin'), async (req, res) => {
  try {
    const { email, password, role, phone } = req.body;
    if (!email || !password || !role) return res.status(400).json({ error: 'Missing fields' });
    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (email, password_hash, role, phone) VALUES ($1,$2,$3,$4)
       RETURNING id, email, role, phone`,
      [email, hash, role, phone || null]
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
    if (!['customer','agency','guard','admin'].includes(role))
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