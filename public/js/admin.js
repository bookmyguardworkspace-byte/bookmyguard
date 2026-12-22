let token = localStorage.getItem('bmg_admin_token');
const $ = id => document.getElementById(id);
const headers = () => ({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` });

$('logoutBtn').onclick = () => { localStorage.removeItem('bmg_admin_token'); location.reload(); };

$('loginBtn').onclick = async () => {
  const res = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: $('email').value, password: $('password').value })
  });
  const data = await res.json();
  if (!res.ok) { $('err').textContent = data.error; return; }
  if (data.user.role !== 'admin') { $('err').textContent = 'Not an admin account'; return; }
  token = data.token;
  localStorage.setItem('bmg_admin_token', token);
  load();
};

async function load() {
  if (!token) return;
  $('loginBox').classList.add('hidden');
  $('mainBox').classList.remove('hidden');

  const exRes = await fetch('/api/admin/exceptions', { headers: headers() });
  const ex = exRes.ok ? await exRes.json() : { staleMatching: [], staleAssigned: [], sosEvents: [] };
  $('exceptions').innerHTML = `
    <p><b>Stale matching (>10 min):</b> ${ex.staleMatching.length}</p>
    <p><b>Guard ack timeout (>2 min):</b> ${ex.staleAssigned.length}</p>
    <p><b>SOS alerts (24h):</b> ${ex.sosEvents.length}</p>
    ${ex.sosEvents.map(s => `<div class="card" style="border-left:4px solid var(--danger)"><b>SOS</b> on ${s.booking_ref} at ${new Date(s.created_at).toLocaleString()}</div>`).join('')}
  `;

  const agRes = await fetch('/api/admin/agencies', { headers: headers() });
  const agencies = agRes.ok ? await agRes.json() : [];
  $('agencies').innerHTML = agencies.map(a => `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <b>${a.name}</b>
        <span class="badge badge-${a.status}">${a.status}</span>
      </div>
      <p class="muted">PSARA: ${a.psara_licence_number} · Territory: ${a.permitted_territory}</p>
      <p class="muted">Valid until: ${a.licence_valid_until || 'N/A'} · Email: ${a.email}</p>
      ${a.status === 'pending' ? `
        <div class="row" style="margin-top:10px">
          <button class="btn btn-sm" onclick="verifyAgency(${a.id},'verified')">Approve</button>
          <button class="btn btn-danger btn-sm" onclick="verifyAgency(${a.id},'rejected')">Reject</button>
        </div>` : ''}
    </div>
  `).join('') || '<p class="muted">No agencies yet.</p>';

  const auRes = await fetch('/api/admin/audit', { headers: headers() });
  const audit = auRes.ok ? await auRes.json() : [];
  $('audit').innerHTML = audit.slice(0, 30).map(a =>
    `<div class="muted" style="padding:3px 0;border-bottom:1px solid var(--border)">
      ${new Date(a.created_at).toLocaleString()} — <b>${a.action}</b> (${a.role}) ${a.entity_type ? `#${a.entity_id}` : ''}
    </div>`
  ).join('');
}

window.verifyAgency = async (id, status) => {
  let reason = null;
  if (status === 'rejected') reason = prompt('Rejection reason:');
  if (status === 'rejected' && !reason) return;
  await fetch(`/api/admin/agencies/${id}/verify`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ status, reason })
  });
  load();
};

if (token) load();