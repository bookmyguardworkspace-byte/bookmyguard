let token = localStorage.getItem('bmg_admin_token');
const $ = id => document.getElementById(id);

$('logoutBtn').onclick = () => { localStorage.removeItem('bmg_admin_token'); location.reload(); };

$('loginBtn').onclick = async () => {
  const res = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: $('email').value, password: $('password').value })
  });
  const data = await res.json();
  if (!res.ok) { $('err').textContent = data.error; return; }
  if (data.user.role !== 'admin') { $('err').textContent = 'Not admin'; return; }
  token = data.token;
  localStorage.setItem('bmg_admin_token', token);
  load();
};

async function load() {
  if (!token) return;
  $('loginBox').classList.add('hidden');
  $('mainBox').classList.remove('hidden');
  const headers = { 'Authorization': `Bearer ${token}` };
  const ex = await fetch('/api/admin/exceptions', { headers });
  const exData = ex.ok ? await ex.json() : { staleMatching: [], staleAssigned: [] };
  $('exceptions').innerHTML = `
    <p>Stale matching: ${exData.staleMatching.length}</p>
    <p>Stale assigned: ${exData.staleAssigned.length}</p>
  `;
  const au = await fetch('/api/admin/audit', { headers });
  const audit = au.ok ? await au.json() : [];
  $('audit').innerHTML = audit.slice(0, 20).map(a =>
    `<div class="muted">${new Date(a.created_at).toLocaleString()} — ${a.action} (${a.role})</div>`
  ).join('');
}

if (token) load();