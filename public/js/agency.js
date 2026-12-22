const API = '';
let token = localStorage.getItem('bmg_agency_token');
const $ = id => document.getElementById(id);

$('logoutBtn').onclick = () => { localStorage.removeItem('bmg_agency_token'); location.reload(); };

$('loginBtn').onclick = async () => {
  const res = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: $('email').value, password: $('password').value })
  });
  const data = await res.json();
  if (!res.ok) { $('err').textContent = data.error; return; }
  token = data.token;
  localStorage.setItem('bmg_agency_token', token);
  load();
};

async function load() {
  if (!token) return;
  $('loginBox').classList.add('hidden');
  $('mainBox').classList.remove('hidden');
  const headers = { 'Authorization': `Bearer ${token}` };

  const reqRes = await fetch('/api/agencies/requests', { headers });
  const requests = reqRes.ok ? await reqRes.json() : [];
  $('requests').innerHTML = requests.map(r => `
    <div class="card">
      <b>${r.booking_ref}</b> — ${r.service_type} · ${r.location}
      <button class="btn" onclick="acceptBooking(${r.id})">Accept</button>
    </div>
  `).join('') || '<p class="muted">No requests</p>';

  const guardRes = await fetch('/api/agencies/guards', { headers });
  const guards = guardRes.ok ? await guardRes.json() : [];
  $('guards').innerHTML = guards.map(g => `
    <div>${g.name} — <span class="badge badge-active">${g.status}</span></div>
  `).join('') || '<p class="muted">No guards</p>';
}

window.acceptBooking = async (id) => {
  const res = await fetch(`/api/agencies/bookings/${id}/accept`, {
    method: 'POST', headers: { 'Authorization': `Bearer ${token}` }
  });
  if (res.ok) load(); else alert('Failed');
};

if (token) load();