(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = n => Number(n || 0).toLocaleString();
let es = null, poll = null;

async function tryStats() {
  const r = await fetch('/api/admin/stats'); if (!r.ok) return null; return r.json();
}
function showDash(d) { $('#login').hidden = true; $('#dash').hidden = false; render(d); connect(); }
function showLogin() { $('#dash').hidden = true; $('#login').hidden = false; if (es) es.close(); clearInterval(poll); $('#pw').value = ''; $('#pw').focus(); }

$('#form').addEventListener('submit', async e => {
  e.preventDefault(); $('#err').textContent = '';
  try {
    const r = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#pw').value }) });
    const j = await r.json();
    if (!r.ok) { $('#err').textContent = j.error || 'Sign-in failed'; $('#pw').select(); return; }
    const d = await tryStats(); if (d) showDash(d);
  } catch { $('#err').textContent = 'Network error'; }
});
$('#logout').onclick = async () => { await fetch('/api/admin/logout', { method: 'POST' }); showLogin(); };

function connect() {
  if (es) es.close();
  es = new EventSource('/api/admin/stream');
  es.onmessage = m => { clearInterval(poll); poll = null; render(JSON.parse(m.data)); };
  es.onerror = () => {
    if (poll) return;
    poll = setInterval(async () => { const d = await tryStats(); if (d) render(d); else showLogin(); }, 3000);
  };
}

function render(d) {
  $('#cards').innerHTML = [
    ['Listening now', d.listening, 'hot'], ['Online now', d.online, 'hot'], ['Total visitors', d.totalVisitors], ['Total sessions', d.totalSessions],
    ['Total plays', d.totalPlays], ['Total downloads', d.totalDownloads]
  ].map(([l, v, c]) => `<div class="stat glass ${c || ''}"><small>${l}</small><b>${nf(v)}</b></div>`).join('');
  chart(d.hours);
  list('#topPlayed', d.topPlayed); list('#topDl', d.topDownloaded);
}
function list(sel, items) {
  $(sel).innerHTML = items.length ? items.map((t, i) => `<div class="tl"><span class="n">${i + 1}</span>${t.art ? `<img src="${esc(t.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}<div><b>${esc(t.title || t.id)}</b><span>${esc(t.artist || '')}</span></div><em>${nf(t.count)}</em></div>`).join('') : '<div class="none">No data yet.</div>';
}
function chart(hours) {
  const W = 960, H = 190, pad = 22, bw = (W - pad * 2) / hours.length;
  const max = Math.max(3, ...hours.map(h => Math.max(h.plays, h.downloads, h.visits)));
  const bar = (k, color, off, w) => hours.map((h, i) => { const bh = Math.max(h[k] ? 3 : 0, (H - 40) * h[k] / max); return `<rect x="${pad + i * bw + off}" y="${H - 22 - bh}" width="${w}" height="${bh}" rx="2.5" fill="${color}"><title>${h[k]} ${k} · ${h.h.slice(11)}:00 UTC</title></rect>`; }).join('');
  const w = bw / 3 - 1.5;
  const labels = hours.map((h, i) => i % 4 === 0 ? `<text x="${pad + i * bw}" y="${H - 5}" font-size="11" fill="currentColor" opacity=".5">${new Date(h.h + ':00:00Z').getHours()}:00</text>` : '').join('');
  $('#chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Activity per hour"><line x1="${pad}" x2="${W - pad}" y1="${H - 22}" y2="${H - 22}" stroke="currentColor" opacity=".15"/>${bar('plays', 'var(--acc)', 1, w)}${bar('downloads', '#5ac8fa', 2 + w, w)}${bar('visits', '#a78bfa', 3 + w * 2, w)}${labels}</svg>`;
}

(async () => { const d = await tryStats(); d ? showDash(d) : showLogin(); })();
})();
