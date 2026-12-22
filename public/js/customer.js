let token = localStorage.getItem('bmg_token');
let user = JSON.parse(localStorage.getItem('bmg_user') || 'null');
let selectedService = null;
let authMode = 'login';
let currentStep = 1;

const $ = id => document.getElementById(id);
const authHeaders = () => ({
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${token}`
});

const BASE_RATES = { event: 1200, personal: 900, corporate: 1100, society: 800, instant: 1500 };

// ---------- LANDING -> AUTH ----------
function openAuth(mode = 'login') {
  authMode = mode;
  $('authModal').classList.remove('hidden');
  $('authTitle').textContent = mode === 'login' ? 'Welcome back' : 'Create your account';
  $('authSub').textContent = mode === 'login'
    ? 'Log in to book verified security.'
    : 'Sign up in under a minute.';
  $('phoneWrap').classList.toggle('hidden', mode === 'login');
  $('toggleAuth').textContent = mode === 'login'
    ? 'New here? Create an account'
    : 'Already have an account? Login';
  $('submitAuth').textContent = mode === 'login' ? 'Login' : 'Create account';
  $('authError').textContent = '';
}

['navGetStarted', 'heroGetStarted', 'finalGetStarted'].forEach(id => {
  if ($(id)) $(id).onclick = () => {
    if (token) scrollToBookings();
    else openAuth('register');
  };
});

$('closeAuth').onclick = () => $('authModal').classList.add('hidden');
$('closeBooking').onclick = () => $('bookingModal').classList.add('hidden');
$('closeHelp').onclick = () => $('helpModal').classList.add('hidden');
$('closeHelpBtn').onclick = () => $('helpModal').classList.add('hidden');

$('toggleAuth').onclick = (e) => {
  e.preventDefault();
  openAuth(authMode === 'login' ? 'register' : 'login');
};

$('submitAuth').onclick = async () => {
  const body = {
    email: $('email').value,
    password: $('password').value,
    role: 'customer'
  };
  if (authMode === 'register') body.phone = $('phone').value;
  const res = await fetch(`/api/auth/${authMode}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) { $('authError').textContent = data.error; return; }
  token = data.token;
  user = data.user;
  localStorage.setItem('bmg_token', token);
  localStorage.setItem('bmg_user', JSON.stringify(user));
  $('authModal').classList.add('hidden');
  showCustomerHome();
};

// ---------- SERVICE TILE CLICK ----------
document.querySelectorAll('.tile[data-service]').forEach(t => {
  t.onclick = () => {
    if (!token) { openAuth('register'); return; }
    selectedService = t.dataset.service;
    $('bookingTitle').textContent = `Book ${t.querySelector('h3').textContent}`;
    $('bookingModal').classList.remove('hidden');
    goToStep(1);
  };
});

// ---------- WIZARD ----------
function goToStep(step) {
  currentStep = step;
  document.querySelectorAll('.wizard-pane').forEach(p => {
    p.classList.toggle('hidden', p.dataset.pane != String(step));
  });
  document.querySelectorAll('.wizard-step').forEach(s => {
    s.classList.toggle('active', s.dataset.step == String(step));
  });
  if (step === 3) renderPricePreview();
}

$('toStep2').onclick = () => {
  if (!$('location').value) { alert('Please enter a location'); return; }
  goToStep(2);
};
$('backTo1').onclick = () => goToStep(1);
$('toStep3').onclick = () => {
  if (!$('scheduledAt').value) { alert('Please choose a schedule'); return; }
  goToStep(3);
};
$('backTo2').onclick = () => goToStep(2);

function renderPricePreview() {
  const hrs = parseInt($('duration').value) || 4;
  const cnt = parseInt($('guardCount').value) || 1;
  const base = BASE_RATES[selectedService] || 1000;
  const total = base * hrs * cnt;
  const fee = Math.round(total * 0.12);
  $('pricePreview').innerHTML = `
    <div class="price-row"><span>Hourly rate</span><span>₹${base}</span></div>
    <div class="price-row"><span>Duration × guards</span><span>${hrs}h × ${cnt}</span></div>
    <div class="price-row"><span>Platform fee (12%)</span><span>₹${fee}</span></div>
    <div class="price-row total"><span>Total</span><span>₹${total}</span></div>
    <p class="muted" style="margin-top:8px">
      Free cancellation >24h before start · 50% refund 12–24h · No refund <12h.
    </p>
  `;
}

$('submitBooking').onclick = async () => {
  const body = {
    service_type: selectedService,
    location: $('location').value,
    scheduled_at: $('scheduledAt').value,
    duration_hours: parseInt($('duration').value),
    guard_count: parseInt($('guardCount').value)
  };
  const res = await fetch('/api/bookings', {
    method: 'POST', headers: authHeaders(), body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) { $('bookingError').textContent = data.error; return; }
  $('bookingModal').classList.add('hidden');
  showCustomerHome();
};

// ---------- CUSTOMER HOME ----------
function showCustomerHome() {
  document.querySelectorAll('.landing-section, .hero, .final-cta').forEach(el => el.classList.add('hidden'));
  $('homeSection').classList.remove('hidden');
  loadBookings();
}

function scrollToBookings() {
  showCustomerHome();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function loadBookings() {
  if (!token) return;
  const res = await fetch('/api/bookings', { headers: authHeaders() });
  if (!res.ok) return;
  const list = await res.json();

  const active = list.find(b =>
    ['matching','agency_accepted','guard_assigned','confirmed','in_progress'].includes(b.status)
  );
  if (active) {
    $('statusBanner').classList.remove('hidden');
    $('statusBanner').innerHTML = `
      <span>Booking ${active.booking_ref}: ${active.status.replace(/_/g,' ')}</span>
      <span class="badge badge-${active.status}">${active.status}</span>
    `;
  } else {
    $('statusBanner').classList.add('hidden');
  }

  $('bookingsList').innerHTML = list.map(b => `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <b>${b.booking_ref}</b>
        <span class="badge badge-${b.status}">${b.status.replace(/_/g,' ')}</span>
      </div>
      <p class="muted" style="margin:6px 0">${b.service_type} · ${b.location}</p>
      <p class="muted">${new Date(b.scheduled_at).toLocaleString()} · ${b.duration_hours}h · ${b.guard_count} guard(s)</p>
      ${b.price_total ? `<p style="margin-top:8px;font-weight:700">₹${b.price_total}</p>` : ''}
      ${b.agency_name ? `<p class="muted">Agency: ${b.agency_name}</p>` : ''}
      ${b.guard_name ? `<p class="muted">Guard: ${b.guard_name}</p>` : ''}
      ${['matching','agency_accepted','guard_assigned','confirmed','in_progress'].includes(b.status) ? `
        <div class="row" style="margin-top:10px">
          <button class="btn btn-danger btn-sm" onclick="cancelBooking(${b.id})">Cancel</button>
          <button class="btn btn-danger btn-sm" onclick="sos(${b.id})">SOS</button>
        </div>
      ` : ''}
    </div>
  `).join('') || '<p class="muted">No bookings yet.</p>';
}

window.cancelBooking = async (id) => {
  if (!confirm('Cancel this booking? Refund depends on time to start.')) return;
  const res = await fetch(`/api/bookings/${id}/cancel`, {
    method: 'POST', headers: authHeaders(),
    body: JSON.stringify({ reason: 'Customer cancelled' })
  });
  const data = await res.json();
  if (res.ok) { alert(`Cancelled. Refund: ${data.refundPct}%`); loadBookings(); }
};

window.sos = async (id) => {
  if (!confirm('Trigger SOS? Ops will be alerted immediately.')) return;
  navigator.geolocation?.getCurrentPosition(async pos => {
    await fetch(`/api/bookings/${id}/sos`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude })
    });
    alert('SOS recorded. Call 112 for immediate danger.');
  }, async () => {
    await fetch(`/api/bookings/${id}/sos`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ lat: null, lng: null })
    });
    alert('SOS recorded. Call 112 for immediate danger.');
  });
};

// ---------- BOOT ----------
if (token) {
  showCustomerHome();
} else {
  // Landing page visible by default — no modal until Get Started clicked
}