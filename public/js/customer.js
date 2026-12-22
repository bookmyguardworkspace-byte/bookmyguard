const API = '';
let token = localStorage.getItem('bmg_token');
let user = JSON.parse(localStorage.getItem('bmg_user') || 'null');
let selectedService = null;

const $ = id => document.getElementById(id);

function authHeaders() {
  return { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };
}

function showAuth(mode = 'login') {
  $('authSection').classList.remove('hidden');
  $('homeSection').classList.add('hidden');
  $('authTitle').textContent = mode === 'login' ? 'Login' : 'Register';
  $('phone').classList.toggle('hidden', mode === 'login');
  $('toggleAuth').textContent = mode === 'login' ? 'Switch to Register' : 'Switch to Login';
  $('authSection').dataset.mode = mode;
}

function showHome() {
  $('authSection').classList.add('hidden');
  $('homeSection').classList.remove('hidden');
  $('authBtn').textContent = 'Logout';
  loadBookings();
}

$('authBtn').onclick = () => {
  if (token) { localStorage.clear(); token = null; user = null; showAuth('login'); $('authBtn').textContent = 'Login'; }
  else showAuth('login');
};

$('toggleAuth').onclick = (e) => {
  e.preventDefault();
  const mode = $('authSection').dataset.mode === 'login' ? 'register' : 'login';
  showAuth(mode);
};

$('submitAuth').onclick = async () => {
  const mode = $('authSection').dataset.mode || 'login';
  const body = {
    email: $('email').value,
    password: $('password').value,
    role: 'customer'
  };
  if (mode === 'register') body.phone = $('phone').value;
  const res = await fetch(`/api/auth/${mode}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) { $('authError').textContent = data.error; return; }
  token = data.token; user = data.user;
  localStorage.setItem('bmg_token', token);
  localStorage.setItem('bmg_user', JSON.stringify(user));
  $('authError').textContent = '';
  showHome();
};

document.querySelectorAll('.tile').forEach(t => {
  t.onclick = () => {
    if (!token) { showAuth('login'); return; }
    selectedService = t.dataset.service;
    $('formTitle').textContent = `Book ${t.querySelector('h3').textContent}`;
    $('bookingForm').classList.remove('hidden');
  };
});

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
  loadBookings();
};

async function loadBookings() {
  if (!token) return;
  const res = await fetch('/api/bookings', { headers: authHeaders() });
  if (!res.ok) return;
  const list = await res.json();
  $('bookingsList').innerHTML = list.map(b => `
    <div class="card">
      <b>${b.booking_ref}</b> — ${b.service_type}
      <span class="badge badge-active">${b.status}</span>
      <p class="muted">${b.location} · ${new Date(b.scheduled_at).toLocaleString()}</p>
    </div>
  `).join('');
}

if (token) showHome(); else showAuth('login');