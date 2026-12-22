require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');

const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const JWT_SECRET = process.env.JWT_SECRET;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- HELPERS ----------
const query = (text, params) => pool.query(text, params);

async function audit(userId, role, action, entityType, entityId, metadata = {}) {
  await query(
    `INSERT INTO audit_log (user_id, role, action, entity_type, entity_id, metadata)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [userId, role, action, entityType, entityId, metadata]
  );
}

async function addEvent(bookingId, eventType, actorId, actorRole, metadata = {}) {
  await query(
    `INSERT INTO booking_events (booking_id, event_type, actor_id, actor_role, metadata)
     VALUES ($1,$2,$3,$4,$5)`,
    [bookingId, eventType, actorId, actorRole, metadata]
  );
}

// ---------- BREVO EMAIL ----------
async function sendEmail(to, subject, html) {
  if (!process.env.BREVO_API_KEY) {
    console.log(`[EMAIL SKIPPED] ${to} | ${subject}`);
    return;
  }
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      sender: { name: process.env.BREVO_SENDER_NAME, email: process.env.BREVO_SENDER_EMAIL },
      to: [{ email: to }],
      subject,
      htmlContent: html
    })
  });
  if (!res.ok) console.error('Brevo error:', await res.text());
}

async function sendOTP(email, code) {
  await sendEmail(email, 'Your BookMyGuard OTP',
    `<p>Your verification code is <b>${code}</b>. Valid for 10 minutes.</p>`);
}

async function sendBookingStatus(email, booking, message) {
  await sendEmail(email, `BookMyGuard: ${booking.booking_ref} — ${booking.status}`,
    `<p>${message}</p><p>Booking: ${booking.booking_ref}</p>`);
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

// ---------- AUTH ROUTES ----------
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, role, phone } = req.body;
    if (!email || !password || !role) return res.status(400).json({ error: 'Missing fields' });
    const hash = await bcrypt.hash(password, 10);
    const result = await query(
      `INSERT INTO users (email, password_hash, role, phone) VALUES ($1,$2,$3,$4) RETURNING id, email, role`,
      [email, hash, role, phone]
    );
    const user = result.rows[0];
    const token = jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
    await audit(user.id, user.role, 'register', 'user', user.id);
    res.json({ user, token });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email exists' });
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const result = await query(`SELECT * FROM users WHERE email=$1`, [email]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash)))
      return res.status(401).json({ error: 'Invalid credentials' });
    const token = jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ user: { id: user.id, email: user.email, role: user.role }, token });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// OTP send
app.post('/api/auth/otp/send', async (req, res) => {
  try {
    const { email } = req.body;
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    await query(
      `INSERT INTO otp_codes (email, code, purpose, expires_at)
       VALUES ($1,$2,'verify', NOW() + INTERVAL '10 minutes')`,
      [email, code]
    );
    await sendOTP(email, code);
    res.json({ ok: true });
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

// ---------- AGENCY ROUTES ----------
app.post('/api/agencies/onboard', auth, requireRole('agency'), async (req, res) => {
  try {
    const { name, psara_licence_number, issuing_authority, permitted_territory,
            licence_valid_until, service_categories, coverage_areas } = req.body;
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

app.get('/api/agencies/requests', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    if (!agency.rows[0]) return res.status(404).json({ error: 'No agency' });
    const result = await query(
      `SELECT b.*, u.email AS customer_email
       FROM bookings b JOIN users u ON b.customer_id=u.id
       WHERE b.status IN ('matching','requested')
       ORDER BY b.created_at DESC`
    );
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agencies/bookings/:id/accept', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT id, status, licence_valid_until FROM agencies WHERE user_id=$1`, [req.user.userId]);
    const a = agency.rows[0];
    if (!a || a.status !== 'verified') return res.status(403).json({ error: 'Agency not verified' });
    if (a.licence_valid_until && new Date(a.licence_valid_until) < new Date())
      return res.status(403).json({ error: 'Licence expired' });

    const result = await query(
      `UPDATE bookings SET agency_id=$1, status='agency_accepted', updated_at=NOW()
       WHERE id=$2 AND status IN ('matching','requested') RETURNING *`,
      [a.id, req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Booking not available' });
    await addEvent(req.params.id, 'agency_accepted', req.user.userId, 'agency');
    await audit(req.user.userId, 'agency', 'accept_booking', 'booking', req.params.id);
    res.json(result.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agencies/bookings/:id/assign', auth, requireRole('agency'), async (req, res) => {
  try {
    const { guard_id } = req.body;
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    const a = agency.rows[0];
    const guard = await query(`SELECT * FROM guards WHERE id=$1 AND agency_id=$2`, [guard_id, a.id]);
    if (!guard.rows[0]) return res.status(404).json({ error: 'Guard not in your agency' });

    const result = await query(
      `UPDATE bookings SET guard_id=$1, status='guard_assigned', updated_at=NOW()
       WHERE id=$2 AND agency_id=$3 RETURNING *`,
      [guard_id, req.params.id, a.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Booking not found' });
    await addEvent(req.params.id, 'guard_assigned', req.user.userId, 'agency', { guard_id });
    await audit(req.user.userId, 'agency', 'assign_guard', 'booking', req.params.id, { guard_id });
    res.json(result.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/agencies/guards', auth, requireRole('agency'), async (req, res) => {
  try {
    const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
    if (!agency.rows[0]) return res.json([]);
    const result = await query(`SELECT * FROM guards WHERE agency_id=$1`, [agency.rows[0].id]);
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- BOOKING ROUTES (Customer) ----------
app.post('/api/bookings', auth, requireRole('customer'), async (req, res) => {
  try {
    const { service_type, location, scheduled_at, duration_hours, guard_count } = req.body;
    const ref = 'BMG-' + Date.now().toString().slice(-8);
    const result = await query(
      `INSERT INTO bookings (booking_ref, customer_id, service_type, location, scheduled_at, duration_hours, guard_count, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'requested') RETURNING *`,
      [ref, req.user.userId, service_type, location, scheduled_at, duration_hours, guard_count || 1]
    );
    const booking = result.rows[0];
    await addEvent(booking.id, 'requested', req.user.userId, 'customer');
    await audit(req.user.userId, 'customer', 'create_booking', 'booking', booking.id);

    // Move to matching
    await query(`UPDATE bookings SET status='matching', updated_at=NOW() WHERE id=$1`, [booking.id]);
    await addEvent(booking.id, 'matching', null, 'system');

    // Notify customer
    const user = await query(`SELECT email FROM users WHERE id=$1`, [req.user.userId]);
    await sendBookingStatus(user.rows[0].email, booking, 'Your request is being matched with agencies.');

    res.json(booking);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/bookings', auth, async (req, res) => {
  try {
    let result;
    if (req.user.role === 'customer') {
      result = await query(`SELECT * FROM bookings WHERE customer_id=$1 ORDER BY created_at DESC`, [req.user.userId]);
    } else if (req.user.role === 'agency') {
      const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
      result = await query(`SELECT * FROM bookings WHERE agency_id=$1 ORDER BY created_at DESC`, [agency.rows[0]?.id || 0]);
    } else if (req.user.role === 'guard') {
      result = await query(
        `SELECT b.* FROM bookings b JOIN guards g ON b.guard_id=g.id WHERE g.user_id=$1`,
        [req.user.userId]
      );
    } else if (req.user.role === 'admin') {
      result = await query(`SELECT * FROM bookings ORDER BY created_at DESC`);
    }
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/bookings/:id', auth, async (req, res) => {
  try {
    const result = await query(`SELECT * FROM bookings WHERE id=$1`, [req.params.id]);
    const booking = result.rows[0];
    if (!booking) return res.status(404).json({ error: 'Not found' });

    // Isolation check
    if (req.user.role === 'customer' && booking.customer_id !== req.user.userId)
      return res.status(403).json({ error: 'Forbidden' });
    if (req.user.role === 'agency') {
      const agency = await query(`SELECT id FROM agencies WHERE user_id=$1`, [req.user.userId]);
      if (booking.agency_id !== agency.rows[0]?.id) return res.status(403).json({ error: 'Forbidden' });
    }

    const events = await query(
      `SELECT * FROM booking_events WHERE booking_id=$1 ORDER BY created_at`, [req.params.id]
    );
    res.json({ booking, events: events.rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Cancel + refund ladder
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
    else refundPct = 0;

    const updated = await query(
      `UPDATE bookings SET status='cancelled', cancellation_reason=$1, updated_at=NOW()
       WHERE id=$2 RETURNING *`,
      [req.body.reason || 'No reason', req.params.id]
    );
    await addEvent(req.params.id, 'cancelled', req.user.userId, req.user.role, { refundPct });
    await audit(req.user.userId, req.user.role, 'cancel_booking', 'booking', req.params.id, { refundPct });
    res.json({ booking: updated.rows[0], refundPct });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- GUARD ROUTES ----------
app.get('/api/guards/jobs', auth, requireRole('guard'), async (req, res) => {
  try {
    const result = await query(
      `SELECT b.* FROM bookings b JOIN guards g ON b.guard_id=g.id WHERE g.user_id=$1 ORDER BY b.scheduled_at`,
      [req.user.userId]
    );
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/guards/jobs/:id/checkin', auth, requireRole('guard'), async (req, res) => {
  try {
    const { lat, lng } = req.body;
    const result = await query(
      `UPDATE bookings SET status='in_progress', updated_at=NOW()
       WHERE id=$1 AND status='confirmed' RETURNING *`, [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not ready' });
    await addEvent(req.params.id, 'checkin', req.user.userId, 'guard', { lat, lng });
    res.json(result.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/guards/jobs/:id/checkout', auth, requireRole('guard'), async (req, res) => {
  try {
    const result = await query(
      `UPDATE bookings SET status='completed', updated_at=NOW()
       WHERE id=$1 AND status='in_progress' RETURNING *`, [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not in progress' });
    await addEvent(req.params.id, 'checkout', req.user.userId, 'guard');
    res.json(result.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- ADMIN ROUTES ----------
app.get('/api/admin/exceptions', auth, requireRole('admin'), async (req, res) => {
  try {
    const staleMatching = await query(
      `SELECT * FROM bookings WHERE status='matching' AND created_at < NOW() - INTERVAL '10 minutes'`
    );
    const staleAssigned = await query(
      `SELECT * FROM bookings WHERE status='guard_assigned' AND updated_at < NOW() - INTERVAL '2 minutes'`
    );
    res.json({
      staleMatching: staleMatching.rows,
      staleAssigned: staleAssigned.rows
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/agencies/:id/verify', auth, requireRole('admin'), async (req, res) => {
  try {
    const { status, reason } = req.body;
    const result = await query(
      `UPDATE agencies SET status=$1, rejection_reason=$2 WHERE id=$3 RETURNING *`,
      [status, reason || null, req.params.id]
    );
    await audit(req.user.userId, 'admin', 'verify_agency', 'agency', req.params.id, { status });
    res.json(result.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/admin/audit', auth, requireRole('admin'), async (req, res) => {
  try {
    const result = await query(`SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 200`);
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- SOS ----------
app.post('/api/bookings/:id/sos', auth, async (req, res) => {
  try {
    const { lat, lng } = req.body;
    await addEvent(req.params.id, 'sos', req.user.userId, req.user.role, { lat, lng });
    await audit(req.user.userId, req.user.role, 'sos_triggered', 'booking', req.params.id, { lat, lng });
    // Alert all admins
    const admins = await query(`SELECT email FROM users WHERE role='admin'`);
    for (const a of admins.rows) {
      await sendEmail(a.email, '🚨 SOS ALERT',
        `<p>SOS triggered on booking ${req.params.id} at ${lat},${lng}</p>`);
    }
    res.json({ ok: true, message: 'SOS recorded. Call 112 for immediate danger.' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- TIMERS (Simple, In-Process) ----------
setInterval(async () => {
  try {
    // Agency response timeout: matching > 10 min
    await query(
      `UPDATE bookings SET status='matching_expired', updated_at=NOW()
       WHERE status='matching' AND created_at < NOW() - INTERVAL '10 minutes'`
    );
    // Guard ack timeout: guard_assigned > 2 min
    await query(
      `UPDATE bookings SET status='guard_ack_timeout', updated_at=NOW()
       WHERE status='guard_assigned' AND updated_at < NOW() - INTERVAL '2 minutes'`
    );
  } catch (e) {
    console.error('Timer error:', e.message);
  }
}, 30000);

// ---------- START ----------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`BookMyGuard running on port ${PORT}`));