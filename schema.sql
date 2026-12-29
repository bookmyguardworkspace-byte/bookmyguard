-- Users: all roles
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('customer','agency','guard','admin')),
  phone VARCHAR(20),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Agencies: PSARA fields
CREATE TABLE IF NOT EXISTS agencies (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  psara_licence_number VARCHAR(100),
  issuing_authority VARCHAR(255),
  permitted_territory VARCHAR(255),
  licence_valid_until DATE,
  service_categories TEXT[],
  coverage_areas TEXT[],
  status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected','suspended')),
  rejection_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Guards: belong to agency
CREATE TABLE IF NOT EXISTS guards (
  id SERIAL PRIMARY KEY,
  agency_id INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name VARCHAR(255) NOT NULL,
  phone VARCHAR(20),
  skills TEXT[],
  status VARCHAR(20) DEFAULT 'available' CHECK (status IN ('available','on_duty','inactive')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Bookings: 18-stage lifecycle
CREATE TABLE IF NOT EXISTS bookings (
  id SERIAL PRIMARY KEY,
  booking_ref VARCHAR(50) UNIQUE NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES users(id),
  agency_id INTEGER REFERENCES agencies(id),
  guard_id INTEGER REFERENCES guards(id),
  service_type VARCHAR(50) NOT NULL,
  location TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  duration_hours INTEGER NOT NULL,
  guard_count INTEGER DEFAULT 1,
  status VARCHAR(30) DEFAULT 'requested',
  price_total NUMERIC(10,2),
  bmg_fee NUMERIC(10,2),
  agency_payable NUMERIC(10,2),
  cancellation_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Every state change recorded
CREATE TABLE IF NOT EXISTS booking_events (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  event_type VARCHAR(50) NOT NULL,
  actor_id INTEGER REFERENCES users(id),
  actor_role VARCHAR(20),
  metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Audit log: immutable, append-only
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  role VARCHAR(20),
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50),
  entity_id INTEGER,
  metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- OTP codes for email verification
CREATE TABLE IF NOT EXISTS otp_codes (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  code VARCHAR(6) NOT NULL,
  purpose VARCHAR(30) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Settlements: per-booking money tracking
CREATE TABLE IF NOT EXISTS settlements (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER UNIQUE NOT NULL REFERENCES bookings(id),
  gross_amount NUMERIC(10,2) NOT NULL,
  bmg_fee NUMERIC(10,2) NOT NULL,
  agency_payable NUMERIC(10,2) NOT NULL,
  status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending','paid','disputed')),
  paid_at TIMESTAMPTZ,
  reference VARCHAR(100),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes for agency isolation and timers
CREATE INDEX IF NOT EXISTS idx_bookings_agency ON bookings(agency_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);
CREATE INDEX IF NOT EXISTS idx_guards_agency ON guards(agency_id);
CREATE INDEX IF NOT EXISTS idx_events_booking ON booking_events(booking_id);


-- ============================================================
-- MIGRATIONS (idempotent additions)
-- ============================================================

-- Users: verification, status, consent, OAuth & profile columns
ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'active' CHECK (status IN ('unverified','active','suspended'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS name VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS facebook_id VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(30) DEFAULT 'local';

-- OTP codes: attempts, channel, phone, resend tracking
ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS attempts INTEGER DEFAULT 0;
ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS channel VARCHAR(20) DEFAULT 'email';
ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS phone VARCHAR(20);
ALTER TABLE otp_codes ADD COLUMN IF NOT EXISTS resend_count INTEGER DEFAULT 0;

-- Refresh tokens
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);

-- Ratings
CREATE TABLE IF NOT EXISTS ratings (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER UNIQUE NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Settlements: recorded_by
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS recorded_by INTEGER REFERENCES users(id);

-- Bookings: arrival_code & payment_status
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS arrival_code VARCHAR(6);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','refunded','failed'));

-- Booking locations (live guard tracking)
CREATE TABLE IF NOT EXISTS booking_locations (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  guard_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  accuracy DOUBLE PRECISION,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_booking_locations_booking ON booking_locations(booking_id, created_at DESC);

-- App config
CREATE TABLE IF NOT EXISTS app_config (
  key VARCHAR(100) PRIMARY KEY,
  value JSONB,
  updated_by INTEGER REFERENCES users(id),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Push tokens
CREATE TABLE IF NOT EXISTS push_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  platform VARCHAR(30),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, token)
);

-- Seed app_config defaults
INSERT INTO app_config (key, value) VALUES
  ('fee_pct', '12'::jsonb),
  ('service_areas', '["Bengaluru Urban","Bengaluru Rural"]'::jsonb),
  ('categories', '["event","personal","corporate","society","instant"]'::jsonb),
  ('cancel_24h_pct', '100'::jsonb),
  ('cancel_12h_pct', '50'::jsonb),
  ('matching_timeout_min', '10'::jsonb),
  ('guard_ack_timeout_min', '2'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Guards: detailed verification, trusted badge, and admin approval workflow
ALTER TABLE guards ADD COLUMN IF NOT EXISTS email VARCHAR(255);
ALTER TABLE guards ADD COLUMN IF NOT EXISTS id_proof_type VARCHAR(50);
ALTER TABLE guards ADD COLUMN IF NOT EXISTS id_proof_number VARCHAR(100);
ALTER TABLE guards ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE guards ADD COLUMN IF NOT EXISTS experience_years INTEGER DEFAULT 0;
ALTER TABLE guards ADD COLUMN IF NOT EXISTS trusted_badge BOOLEAN DEFAULT FALSE;
ALTER TABLE guards ADD COLUMN IF NOT EXISTS verification_status VARCHAR(20) DEFAULT 'pending';
ALTER TABLE guards ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES users(id);
ALTER TABLE guards ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE guards ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
