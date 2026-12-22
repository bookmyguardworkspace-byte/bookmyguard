let token = localStorage.getItem('bmg_token');
let user = JSON.parse(localStorage.getItem('bmg_user') || 'null');
let selectedService = null;

const $ = id => document.getElementById(id);
const authHeaders = () => ({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` });

const BASE_RATES = { event: 1200, personal: 900, corporate: 1100, society: 800, instant: 1500 };

function showAuth(mode = 'login') {
  $('authSection').classList.remove('hidden');
  $('homeSection').classList.add('hidden');
  $('authTitle').textContent = mode === 'login' ? 'Login' : 'Register';
  $('phone').classList.toggle('hidden', mode === 'login');
  $('toggleAuth').textContent = mode === 'login' ? 'Switch to Register' : 'Switch to Login';
  $('authSection').dataset.mode = mode;
  $('authError').textContent = '';
}

function showHome() {
  $('authSection').classList.add('hidden');
  $('homeSection').classList.remove('hidden');
  $('authBtn').textContent = 'Logout';
  loadBookings();
}

$('authBtn').onclick = () => {
  if (token) {
    localStorage.removeItem('bmg_token');
    localStorage.removeItem('bmg_user');
    token = null; user = null;
    $('authBtn').textContent = 'Login';
    $('bookingsList').innerHTML = '';
    showAuth('login');
  } else showAuth('login');
};

$('helpBtn').onclick = () => $('helpModal').classList.toggle('hidden');

$('toggleAuth').onclick = (e) => {
  e.preventDefault();
  const mode = $('authSection').dataset.mode === 'login' ? 'register' : 'login';
  showAuth(mode);
};

$('submitAuth').onclick = async () => {
  const mode = $('authSection').dataset.mode || 'login';
  const body = { email: $('email').value, password: $('password').value, role: 'customer' };
  if (mode === 'register') body.phone = $('phone').value;
  const res = await fetch(`/api/auth/${mode}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) { $('authError').textContent = data.error; return; }
  token = data.token; user = data.user;
  localStorage.setItem('bmg_token', token);
  localStorage.setItem('bmg_user', JSON.stringify(user));
  showHome();
};

function updatePricePreview() {
  if (!selectedService) return;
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
    <p class="muted" style="margin-top:8px">Free cancellation >24h before start. 50% refund 12–24h. No refund <12h.</p>
  `;
  $('pricePreview').classList.remove('hidden');
}

document.querySelectorAll('.tile').forEach(t => {
  t.onclick = () => {
    if (!token) { showAuth('login'); return; }
    document.querySelectorAll('.tile').forEach(x => x.classList.remove('selected'));
    t.classList.add('selected');
    selectedService = t.dataset.service;
    $('formTitle').textContent = `Book ${t.querySelector('h3').textContent}`;
    $('bookingForm').classList.remove('hidden');
    updatePricePreview();
  };
});

['duration', 'guardCount'].forEach(id => $(id).addEventListener('input', updatePricePreview));

$('submitBooking').onclick = async () => {
  const body = {
    service_type: selectedService,
    location: $('location').value,
    scheduled_at: $('scheduledAt').value,
    duration_hours: parseInt($('duration').value),
    guard_count: parseInt($('guardCount').value)
  };
  const res = await fetch('/api/bookings', { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) { $('bookingError').textContent = data.error; return; }
  $('bookingSuccess').textContent = `Request created: ${data.booking_ref}`;
  $('bookingError').textContent = '';
  $('bookingForm').classList.add('hidden');
  loadBookings();
};

async function loadBookings() {
  if (!token) return;
  const res = await fetch('/api/bookings', { headers: authHeaders() });
  if (!res.ok) return;
  const list = await res.json();

  if (list.length) {
    const active = list.find(b => ['matching','agency_accepted','guard_assigned','confirmed','in_progress'].includes(b.status));
    if (active) {
      $('statusBanner').classList.remove('hidden');
      $('statusBanner').innerHTML = `
        <span>Booking ${active.booking_ref}: ${active.status.replace(/_/g, ' ')}</span>
        <span class="badge badge-matching">${active.status}</span>
      `;
    } else $('statusBanner').classList.add('hidden');
  }

  $('bookingsList').innerHTML = list.map(b => `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <b>${b.booking_ref}</b>
        <span class="badge badge-${b.status}">${b.status.replace(/_/g, ' ')}</span>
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
    method: 'POST', headers: authHeaders(), body: JSON.stringify({ reason: 'Customer cancelled' })
  });
  const data = await res.json();
  if (res.ok) {
    alert(`Cancelled. Refund: ${data.refundPct}%`);
    loadBookings();
  }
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
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ lat: null, lng: null })
    });
    alert('SOS recorded. Call 112 for immediate danger.');
  });
};

if (token) showHome(); else showAuth('login');