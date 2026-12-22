let token = localStorage.getItem('bmg_agency_token');
const $ = id => document.getElementById(id);
const headers = () => ({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` });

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
  boot();
};

async function boot() {
  if (!token) return;
  $('loginBox').classList.add('hidden');
  const meRes = await fetch('/api/agencies/me', { headers: headers() });
  const agency = await meRes.json();
  if (!agency) {
    $('onboardBox').classList.remove('hidden');
    return;
  }
  $('mainBox').classList.remove('hidden');
  const banner = $('verificationBanner');
  if (agency.status === 'verified') {
    banner.innerHTML = `<b>${agency.name}</b> — <span class="badge badge-verified">Verified</span><p class="muted">PSARA ${agency.psara_licence_number} · Territory: ${agency.permitted_territory}</p>`;
  } else {
    banner.innerHTML = `<b>${agency.name}</b> — <span class="badge badge-${agency.status}">${agency.status}</span><p class="muted">Waiting for Admin verification. You cannot receive requests until verified.</p>`;
  }
  loadRequests();
  loadGuards();
}

$('saveOnboard').onclick = async () => {
  const body = {
    name: $('agencyName').value,
    psara_licence_number: $('psaraLicence').value,
    issuing_authority: $('issuingAuthority').value,
    permitted_territory: $('territory').value,
    licence_valid_until: $('validUntil').value || null,
    service_categories: $('categories').value.split(',').map(s => s.trim()).filter(Boolean)
  };
  const res = await fetch('/api/agencies/onboard', { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) { $('onboardErr').textContent = data.error; return; }
  $('onboardBox').classList.add('hidden');
  boot();
};

async function loadRequests() {
  const res = await fetch('/api/agencies/requests', { headers: headers() });
  const data = await res.json();
  if (data.blocked) {
    $('requests').innerHTML = `<p class="muted">Requests blocked: ${data.reason}</p>`;
    return;
  }
  $('requests').innerHTML = (data.requests || []).map(r => `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <b>${r.booking_ref}</b>
        <span class="badge badge-${r.status}">${r.status}</span>
      </div>
      <p class="muted">${r.service_type} · ${r.location} · ${new Date(r.scheduled_at).toLocaleString()}</p>
      <p class="muted">${r.duration_hours}h · ${r.guard_count} guard(s) · ₹${r.agency_payable || 'TBD'} payable</p>
      <div class="row" style="margin-top:10px">
        <button class="btn btn-sm" onclick="acceptBooking(${r.id})">Accept</button>
        <button class="btn btn-secondary btn-sm" onclick="declineBooking(${r.id})">Decline</button>
      </div>
    </div>
  `).join('') || '<p class="muted">No incoming requests.</p>';
}

async function loadGuards() {
  const res = await fetch('/api/agencies/guards', { headers: headers() });
  const guards = res.ok ? await res.json() : [];
  $('guards').innerHTML = guards.map(g => `
    <div class="row" style="justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)">
      <div><b>${g.name}</b> <span class="badge badge-${g.status}">${g.status}</span></div>
      <div class="muted">${g.phone || ''}</div>
    </div>
  `).join('') || '<p class="muted">No guards yet. Add one above.</p>';
}

$('addGuardBtn').onclick = async () => {
  const res = await fetch('/api/agencies/guards', {
    method: 'POST', headers: headers(),
    body: JSON.stringify({ name: $('guardName').value, phone: $('guardPhone').value })
  });
  if (res.ok) { $('guardName').value = ''; $('guardPhone').value = ''; loadGuards(); }
};

window.acceptBooking = async (id) => {
  const res = await fetch(`/api/agencies/bookings/${id}/accept`, { method: 'POST', headers: headers() });
  if (res.ok) loadRequests(); else alert((await res.json()).error);
};
window.declineBooking = async (id) => {
  const reason = prompt('Reason for decline:');
  if (!reason) return;
  await fetch(`/api/agencies/bookings/${id}/decline`, { method: 'POST', headers: headers(), body: JSON.stringify({ reason }) });
  loadRequests();
};

if (token) boot();