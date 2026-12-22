let token = localStorage.getItem('bmg_guard_token');
const $ = id => document.getElementById(id);
const headers = () => ({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` });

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
  const res = await fetch('/api/guards/jobs', { headers: headers() });
  const jobs = res.ok ? await res.json() : [];
  $('jobs').innerHTML = jobs.map(j => `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <b>${j.booking_ref}</b>
        <span class="badge badge-${j.status}">${j.status.replace(/_/g, ' ')}</span>
      </div>
      <p style="margin:6px 0"><b>${j.service_type}</b> · ${j.location}</p>
      <p class="muted">${new Date(j.scheduled_at).toLocaleString()} · ${j.duration_hours}h</p>
      <p class="muted">Customer: ${j.customer_email || 'N/A'}</p>
      <p class="muted">Estimated payout: ₹${j.agency_payable || 'TBD'} (paid by agency)</p>
      <div class="row" style="margin-top:10px">
        ${j.status === 'guard_assigned' ? `
          <button class="btn btn-sm" onclick="acceptJob(${j.id})">Accept</button>
          <button class="btn btn-secondary btn-sm" onclick="declineJob(${j.id})">Decline</button>` : ''}
        ${j.status === 'confirmed' ? `<button class="btn btn-sm" onclick="checkin(${j.id})">Check In (GPS)</button>` : ''}
        ${j.status === 'in_progress' ? `
          <button class="btn btn-sm" onclick="checkout(${j.id})">Check Out</button>
          <button class="btn btn-secondary btn-sm" onclick="reportIncident(${j.id})">Incident</button>` : ''}
        <button class="btn btn-danger btn-sm" onclick="sos(${j.id})">SOS</button>
      </div>
    </div>
  `).join('') || '<p class="muted">No jobs assigned.</p>';
}

window.acceptJob = async (id) => {
  await fetch(`/api/guards/jobs/${id}/accept`, { method: 'POST', headers: headers() });
  load();
};
window.declineJob = async (id) => {
  const reason = prompt('Reason for decline:');
  if (!reason) return;
  await fetch(`/api/guards/jobs/${id}/decline`, { method: 'POST', headers: headers(), body: JSON.stringify({ reason }) });
  load();
};
window.checkin = async (id) => {
  navigator.geolocation?.getCurrentPosition(async pos => {
    await fetch(`/api/guards/jobs/${id}/checkin`, {
      method: 'POST', headers: headers(),
      body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude })
    });
    load();
  }, async () => {
    await fetch(`/api/guards/jobs/${id}/checkin`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ lat: null, lng: null })
    });
    load();
  });
};
window.checkout = async (id) => {
  await fetch(`/api/guards/jobs/${id}/checkout`, { method: 'POST', headers: headers() });
  load();
};
window.reportIncident = async (id) => {
  const description = prompt('Describe the incident:');
  if (!description) return;
  await fetch(`/api/guards/jobs/${id}/incident`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ description })
  });
  alert('Incident reported.');
};
window.sos = async (id) => {
  if (!confirm('Trigger SOS?')) return;
  await fetch(`/api/bookings/${id}/sos`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ lat: null, lng: null })
  });
  alert('SOS recorded. Call 112 for immediate danger.');
};

if (token) load();