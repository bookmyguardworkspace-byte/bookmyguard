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