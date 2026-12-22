let token = localStorage.getItem('bmg_guard_token');
const $ = id => document.getElementById(id);

$('logoutBtn').onclick = () => { localStorage.removeItem('bmg_guard_token'); location.reload(); };

$('loginBtn').onclick = async () => {
  const res = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: $('email').value, password: $('password').value })
  });
  const data = await res.json();
  if (!res.ok) { $('err').textContent = data.error; return; }
  token = data.token;
  localStorage.setItem('bmg_guard_token', token);
  load();
};

async function load() {
  if (!token) return;
  $('loginBox').classList.add('hidden');
  $('jobs').classList.remove('hidden');
  const res = await fetch('/api/guards/jobs', { headers: { 'Authorization': `Bearer ${token}` } });
  const jobs = res.ok ? await res.json() : [];
  $('jobs').innerHTML = jobs.map(j => `
    <div class="card">
      <b>${j.booking_ref}</b> — ${j.service_type}
      <span class="badge badge-active">${j.status}</span>
      <p class="muted">${j.location} · ${new Date(j.scheduled_at).toLocaleString()}</p>
      ${j.status === 'guard_assigned' ? `<button class="btn" onclick="acceptJob(${j.id})">Accept</button>` : ''}
      ${j.status === 'confirmed' ? `<button class="btn" onclick="checkin(${j.id})">Check In</button>` : ''}
      ${j.status === 'in_progress' ? `<button class="btn" onclick="checkout(${j.id})">Check Out</button>` : ''}
      <button class="btn btn-danger" onclick="sos(${j.id})">SOS</button>
    </div>
  `).join('') || '<p class="muted">No jobs</p>';
}

window.acceptJob = async (id) => {
  await fetch(`/api/guards/jobs/${id}/accept`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}` } });
  load();
};
window.checkin = async (id) => {
  navigator.geolocation?.getCurrentPosition(async pos => {
    await fetch(`/api/guards/jobs/${id}/checkin`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude })
    });
    load();
  }, async () => {
    await fetch(`/api/guards/jobs/${id}/checkin`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: null, lng: null })
    });
    load();
  });
};
window.checkout = async (id) => {
  await fetch(`/api/guards/jobs/${id}/checkout`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}` } });
  load();
};
window.sos = async (id) => {
  if (!confirm('Trigger SOS?')) return;
  await fetch(`/api/bookings/${id}/sos`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ lat: null, lng: null })
  });
  alert('SOS recorded. Call 112 for immediate danger.');
};

if (token) load();