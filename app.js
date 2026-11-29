(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ic = (n, c = '') => `<svg class="i ${c}"><use href="#i-${n}"/></svg>`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { s = Math.max(0, s | 0); return (s / 60 | 0) + ':' + String(s % 60).padStart(2, '0'); };
const enc = encodeURIComponent;
const rnd = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^\w-]/g, '');
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('sonora.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sonora.' + k, JSON.stringify(v)); } catch { } }
};
const api = async u => { const r = await fetch(u); if (!r.ok) throw new Error(r.status); return r.json(); };
const post = (u, b) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), keepalive: true }).catch(() => { });
const hueOf = t => [...String(t.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

/* ---------- state ---------- */
const S = {
  queue: [], idx: -1, nextIdx: -1, shuffle: store.get('shuffle', false), repeat: store.get('repeat', 'off'), autoplay: store.get('autoplay', true),
  vol: store.get('vol', 0.9), liked: store.get('liked', []), playlists: store.get('playlists', []), recent: store.get('recent', []),
  profile: store.get('profile', { artists: {}, genres: {}, tracks: {}, skips: {}, n: 0 }), genres: []
};
const lists = {}; let navTok = 0;
const isLiked = id => S.liked.some(t => t.id === id);
const view = $('#view'), toastEl = $('#toast');
let toastT;
function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('show'), 2400); }

/* ---------- audio engine (two elements: current + preloaded next) ---------- */
let cur = new Audio(), pre = new Audio();
[cur, pre].forEach(a => {
  a.preload = 'auto';
  a.addEventListener('ended', () => a === cur && onEnded());
  a.addEventListener('play', () => a === cur && syncPlay());
  a.addEventListener('pause', () => a === cur && syncPlay());
  a.addEventListener('error', () => a === cur && onError());
  a.addEventListener('timeupdate', () => a === cur && onTimeUpdate());
});
cur.volume = pre.volume = S.vol;
let counted = false, raf = 0, errCount = 0;
const track = () => S.queue[S.idx];

function load(i, start = true) {
  const t = S.queue[i]; if (!t) return;
  S.idx = i; counted = false;
  if (pre.dataset.id === t.id && pre.src) {
    const old = cur; cur = pre; pre = old;
    old.pause(); old.removeAttribute('src'); old.dataset.id = ''; old.load();
  } else {
    cur.pause(); cur.src = t.src; cur.dataset.id = t.id;
  }
  cur.volume = S.vol; try { cur.currentTime = 0; } catch { }
  if (start) cur.play().catch(() => { });
  uiTrack(t); computeNext();
}
function computeNext() {
  const n = S.queue.length;
  if (S.shuffle && n > 1) { let k; do { k = Math.floor(Math.random() * n); } while (k === S.idx); S.nextIdx = k; }
  else if (S.idx + 1 < n) S.nextIdx = S.idx + 1;
  else if (S.repeat === 'all' && n > 0) S.nextIdx = 0;
  else { S.nextIdx = -1; if (S.autoplay) autoplayMore(); }
  renderQueueIfOpen();
}
let apBusy = false;
async function autoplayMore() {
  if (apBusy) return; apBusy = true;
  try {
    const ids = new Set(S.queue.map(t => t.id));
    const recs = (await recommend(12, track(), ids));
    if (recs.length) { S.queue.push(...recs); if (S.nextIdx < 0) S.nextIdx = S.idx + 1; renderQueueIfOpen(); }
  } catch { } finally { apBusy = false; }
}
function prepNext() {
  const t = S.queue[S.nextIdx]; if (!t || pre.dataset.id === t.id) return;
  pre.dataset.id = t.id; pre.src = t.src; pre.load();
}
function next() {
  if (S.nextIdx >= 0) { if (cur.currentTime < 10 && counted === false) skipPenalty(track()); load(S.nextIdx); }
  else if (S.autoplay) { autoplayMore().then(() => { if (S.nextIdx >= 0) load(S.nextIdx); else toast('End of queue'); }); }
  else { cur.pause(); toast('End of queue'); }
}
function prev() {
  if (cur.currentTime > 3 || S.idx <= 0) { cur.currentTime = 0; return; }
  load(S.idx - 1);
}
function onEnded() {
  const t = track(); if (t) bumpProfile(t, 1.5);
  if (S.repeat === 'one') { cur.currentTime = 0; cur.play(); return; }
  next();
}
function onError() {
  errCount++; if (errCount > 3) { toast('Playback problem — check your connection'); errCount = 0; return; }
  toast('Couldn’t play that track, skipping…'); setTimeout(() => next(), 600);
}
function onTimeUpdate() {
  const t = track(); if (!t) return;
  if (!counted && cur.currentTime >= 3) {
    counted = true; errCount = 0;
    post('/api/play', { id: t.id, title: t.title, artist: t.artist, art: t.art });
    bumpProfile(t, 1); addRecent(t);
  }
  if (cur.duration && cur.duration - cur.currentTime < 20) prepNext();
}
function playList(list, i) { S.queue = list.slice(); load(i); }
function toggle() { if (!track()) return; cur.paused ? cur.play().catch(() => { }) : cur.pause(); }

/* ---------- player UI ---------- */
const player = $('#player'), np = $('#np');
let seeking = false, lyrIdx = -2, lyrData = [];
function syncPlay() {
  const playing = !cur.paused;
  $$('[data-c=play] use').forEach(u => u.setAttribute('href', playing ? '#i-pause' : '#i-play'));
  np.classList.toggle('paused', !playing);
  cancelAnimationFrame(raf); if (playing) raf = requestAnimationFrame(tick);
  hb();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}
function tick() {
  const d = cur.duration || track()?.duration || 0, c = cur.currentTime;
  if (!seeking && d) {
    const v = Math.round(c / d * 1000);
    $$('.seek').forEach(s => { s.value = v; s.style.setProperty('--p', v / 10 + '%'); });
    $('#miniBar').style.transform = `scaleX(${c / d})`;
    $('#pCur').textContent = $('#nCur').textContent = fmt(c);
    $('#pDur').textContent = $('#nDur').textContent = fmt(d);
  }
  updateLyrics(c);
  if (!cur.paused) raf = requestAnimationFrame(tick);
}
function uiTrack(t) {
  player.hidden = false;
  $('#pArt').src = $('#nArt').src = t.art;
  $('#pTitle').textContent = $('#nTitle').textContent = t.title;
  $('#pArtist').textContent = $('#nArtist').textContent = t.artist;
  $('#npBg').style.backgroundImage = `url("${t.art.replace(/"/g, '%22')}")`;
  document.documentElement.style.setProperty('--hue', hueOf(t));
  document.title = `${t.title} · ${t.artist}`;
  $$('.seek').forEach(s => { s.value = 0; s.style.setProperty('--p', '0%'); });
  $('#pDur').textContent = $('#nDur').textContent = fmt(t.duration);
  syncLike(); syncModes(); renderLyrics(t);
  $$('.row[data-id]').forEach(r => r.classList.toggle('cur', r.dataset.id === t.id));
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || '', artwork: [{ src: new URL(t.art, location.href).href, sizes: '600x600' }] });
  }
}
function syncModes() {
  $$('[data-c=shuffle]').forEach(b => b.classList.toggle('on', S.shuffle));
  $$('[data-c=repeat]').forEach(b => { b.classList.toggle('on', S.repeat !== 'off'); b.title = 'Repeat: ' + S.repeat; b.style.opacity = S.repeat === 'one' ? 1 : ''; });
  $$('[data-c=repeat] use').forEach(u => u.setAttribute('href', '#i-repeat'));
}
function syncLike() {
  const t = track(); $$('[data-c=like]').forEach(b => b.classList.toggle('on', !!t && isLiked(t.id)));
  $$('.like[data-id-l]').forEach(b => b.classList.toggle('on', isLiked(b.dataset.idL)));
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', toggle); ms.setActionHandler('pause', toggle);
  ms.setActionHandler('previoustrack', prev); ms.setActionHandler('nexttrack', next);
  try { ms.setActionHandler('seekto', e => { cur.currentTime = e.seekTime; }); } catch { }
}

/* seek & volume */
$$('.seek').forEach(s => {
  s.addEventListener('input', () => { seeking = true; s.style.setProperty('--p', s.value / 10 + '%'); const d = cur.duration || 0; $$('.seek').forEach(o => { if (o !== s) { o.value = s.value; o.style.setProperty('--p', s.value / 10 + '%'); } }); $('#pCur').textContent = $('#nCur').textContent = fmt(d * s.value / 1000); });
  s.addEventListener('change', () => { if (cur.duration) cur.currentTime = cur.duration * s.value / 1000; seeking = false; tick(); });
});
function setVol(v) { S.vol = v; cur.volume = pre.volume = v; $$('.vol').forEach(e => { e.value = v * 100; e.style.setProperty('--p', v * 100 + '%'); }); store.set('vol', v); }
$$('.vol').forEach(v => v.addEventListener('input', () => setVol(v.value / 100)));
setVol(S.vol);

/* ---------- lyrics ---------- */
function renderLyrics(t) {
  const box = $('#lyrics'); lyrIdx = -2; lyrData = t.lyrics || [];
  box.innerHTML = lyrData.length ? lyrData.map((l, i) => `<div class="ly" data-i="${i}" data-d="4">${esc(l.text)}</div>`).join('')
    : `<div class="nolyr">Lyrics aren’t available for this song.</div>`;
  box.scrollTop = 0;
}
function updateLyrics(c) {
  if (!lyrData.length || !np.classList.contains('open')) return;
  let lo = 0, hi = lyrData.length - 1, a = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (lyrData[m].t <= c + 0.15) { a = m; lo = m + 1; } else hi = m - 1; }
  if (a === lyrIdx) return; lyrIdx = a;
  const box = $('#lyrics'), els = box.children;
  for (let i = 0; i < els.length; i++) { const d = a < 0 ? 4 : Math.abs(i - a); els[i].dataset.d = d > 2 ? 4 : d; els[i].classList.toggle('act', i === a); }
  if (a >= 0 && !box.hidden) { const el = els[a]; box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' }); }
}
$('#lyrics').addEventListener('click', e => { const l = e.target.closest('.ly'); if (l && lyrData[+l.dataset.i]) { cur.currentTime = lyrData[+l.dataset.i].t; if (cur.paused) cur.play(); } });

/* ---------- queue panel ---------- */
function renderQueueIfOpen() { if (!$('#queue').hidden) renderQueue(); }
function renderQueue() {
  const q = $('#queue'); lists.queue = S.queue;
  const up = S.queue.map((t, i) => [t, i]).filter(([, i]) => i >= S.idx);
  q.innerHTML = `<div class="qhead"><b>Playing next</b><span class="sw ${S.autoplay ? 'on' : ''}" data-c="autoplay"><span>Autoplay</span><i></i></span></div>` +
    up.map(([t, i]) => row(t, 'queue', i)).join('');
}
function setTab(name) {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $('#lyrics').hidden = name !== 'lyrics'; $('#queue').hidden = name !== 'queue';
  if (name === 'queue') renderQueue(); else { lyrIdx = -2; updateLyrics(cur.currentTime); }
}
function openNP(tab) { if (!track()) return; np.classList.add('open'); np.setAttribute('aria-hidden', 'false'); if (tab) setTab(tab); lyrIdx = -2; tick(); }
function closeNP() { np.classList.remove('open'); np.setAttribute('aria-hidden', 'true'); }
$('#npClose').onclick = closeNP; $('#plOpen').onclick = () => openNP();
$$('.tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));

/* ---------- library / profile ---------- */
function toggleLike(t) {
  if (isLiked(t.id)) { S.liked = S.liked.filter(x => x.id !== t.id); toast('Removed from Liked Songs'); }
  else { S.liked.unshift(strip(t)); bumpProfile(t, 3); toast('Added to Liked Songs'); }
  store.set('liked', S.liked); syncLike();
  $$(`.like[data-id-l="${CSS.escape(t.id)}"]`).forEach(b => { b.classList.toggle('on', isLiked(t.id)); b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); });
}
const strip = t => ({ id: t.id, title: t.title, artist: t.artist, album: t.album, genre: t.genre, duration: t.duration, art: t.art, src: t.src, lyrics: t.lyrics, canDownload: t.canDownload, source: t.source, license: t.license });
function addRecent(t) { S.recent = [strip(t), ...S.recent.filter(x => x.id !== t.id)].slice(0, 30); store.set('recent', S.recent); }
function bumpProfile(t, w) {
  const p = S.profile; p.artists[t.artist] = (p.artists[t.artist] || 0) + w; if (t.genre) p.genres[t.genre] = (p.genres[t.genre] || 0) + w;
  p.tracks[t.id] = (p.tracks[t.id] || 0) + 1;
  if (++p.n % 10 === 0) { for (const k of ['artists', 'genres']) for (const x in p[k]) { p[k][x] *= 0.92; if (p[k][x] < 0.2) delete p[k][x]; } }
  const keys = Object.keys(p.tracks); if (keys.length > 400) keys.slice(0, 100).forEach(k => delete p.tracks[k]);
  store.set('profile', p);
}
function skipPenalty(t) { if (!t) return; const p = S.profile; p.skips[t.id] = (p.skips[t.id] || 0) + 1; if (t.genre) p.genres[t.genre] = (p.genres[t.genre] || 0) - 0.5; store.set('profile', p); }
function savePlaylists() { store.set('playlists', S.playlists); renderSidebarPlaylists(); }
function renderSidebarPlaylists() {
  $('#plist').innerHTML = S.playlists.length ? S.playlists.map(p => `<a href="#/playlist/${p.id}">${esc(p.name)}</a>`).join('') : '<small>No playlists yet</small>';
}

/* ---------- recommendations ---------- */
let poolC = null, poolT = 0;
const topKeys = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).filter(e => e[1] > 0).map(e => e[0]);
async function getPool() {
  if (poolC && Date.now() - poolT < 3e5) return poolC;
  const gs = topKeys(S.profile.genres, 3), as = topKeys(S.profile.artists, 2);
  const reqs = [api('/api/tracks?order=popular&limit=50'), ...gs.map(g => api(`/api/tracks?genre=${enc(g)}&limit=40`)), ...as.map(a => api(`/api/tracks?q=${enc(a)}&limit=20`))];
  const m = new Map();
  (await Promise.allSettled(reqs)).forEach(r => r.status === 'fulfilled' && r.value.tracks.forEach(t => m.set(t.id, t)));
  poolC = [...m.values()]; poolT = Date.now(); return poolC;
}
async function recommend(n, seed, exclude = new Set()) {
  const pool = await getPool(), p = S.profile;
  const gmax = Math.max(1, ...Object.values(p.genres)), amax = Math.max(1, ...Object.values(p.artists));
  const recent = new Set(S.recent.slice(0, 8).map(t => t.id));
  const scored = pool.filter(t => !exclude.has(t.id)).map(t => {
    let s = 3 * Math.max(0, p.genres[t.genre] || 0) / gmax + 2 * Math.max(0, p.artists[t.artist] || 0) / amax;
    if (seed) { if (seed.genre && seed.genre === t.genre) s += 2.5; if (seed.artist === t.artist) s += 1.2; }
    if (isLiked(t.id)) s += 0.4;
    s -= Math.min(2, (p.tracks[t.id] || 0) * 0.5) + (p.skips[t.id] || 0) * 2 + (recent.has(t.id) ? 2 : 0);
    return [t, s + Math.random() * 0.7];
  }).sort((a, b) => b[1] - a[1]);
  return scored.slice(0, n).map(x => x[0]);
}

/* ---------- views ---------- */
const lk = t => `<button class="ib like${isLiked(t.id) ? ' on' : ''}" data-a="like" data-id-l="${esc(t.id)}" title="Like">${ic('heart')}</button>`;
function row(t, key, i) {
  const c = track()?.id === t.id;
  return `<div class="row${c ? ' cur' : ''}" data-k="${key}" data-i="${i}" data-id="${esc(t.id)}"><img loading="lazy" decoding="async" src="${esc(t.art)}" alt=""><div class="meta"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div><span class="alb">${esc(t.album)}</span>${lk(t)}<span class="dur">${fmt(t.duration)}</span><button class="ib" data-a="menu" title="More">${ic('more', 'f')}</button></div>`;
}
const rows = (list, key) => { lists[key] = list; return `<div class="rows">${list.map((t, i) => row(t, key, i)).join('')}</div>`; };
function shelf(title, list, key) {
  if (!list.length) return ''; lists[key] = list;
  return `<section class="shelf"><h2>${esc(title)}</h2><div class="scroller">${list.map((t, i) => `<div class="card" data-k="${key}" data-i="${i}" data-id="${esc(t.id)}"><div class="cart"><img loading="lazy" decoding="async" src="${esc(t.art)}" alt=""><span class="cplay">${ic('play', 'f')}</span></div><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>`).join('')}</div></section>`;
}
const genreChips = () => `<div class="chips">${S.genres.slice(0, 10).map(g => `<a class="chip" href="#/genre/${enc(g.id)}">${esc(g.name)}</a>`).join('')}</div>`;
const skeleton = () => `<div class="sk" style="height:40px;width:260px;margin:8px 0 24px"></div><div class="scroller">${'<div class="sk" style="width:168px;height:215px;flex:none"></div>'.repeat(6)}</div>`;

async function home() {
  const tok = navTok; view.innerHTML = `<h1>${greet()}</h1>` + skeleton();
  const [trend, rec] = await Promise.all([api('/api/tracks?order=popular&limit=20').catch(() => ({ tracks: [] })), recommend(14).catch(() => [])]);
  if (tok !== navTok) return;
  const a = topKeys(S.profile.artists, 1)[0];
  const hasHist = Object.keys(S.profile.genres).length > 0;
  view.innerHTML = `<h1>${greet()}</h1>` +
    (S.recent.length ? shelf('Recently Played', S.recent.slice(0, 14), 'recent') : '') +
    shelf(hasHist ? 'Made For You' : 'Start Here', rec, 'rec') +
    (a ? shelf(`Because you like ${a}`, trend.tracks.filter(t => t.artist !== a).slice(0, 12), 'bec') : '') +
    shelf('Trending Now', trend.tracks, 'trend') +
    `<section class="shelf"><h2>Genres</h2>${genreChips()}</section>` +
    (trend.tracks.length || rec.length ? '' : '<div class="empty">Couldn’t load music. Check your connection and try again.</div>');
}
const greet = () => { const h = new Date().getHours(); return h < 5 ? 'Late night vibes' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

function browse() {
  view.innerHTML = `<h1>Browse</h1><div class="gtiles">${S.genres.map(g => `<a class="gtile" href="#/genre/${enc(g.id)}" style="background:linear-gradient(145deg,hsl(${g.hue} 80% 55%),hsl(${g.hue + 40} 75% 30%))">${esc(g.name)}</a>`).join('')}</div>`;
}
function genre(id) {
  const g = S.genres.find(x => x.id === id) || { name: id, hue: 200 };
  view.innerHTML = `<h1>${esc(g.name)}</h1><div id="pg"></div>`; paged($('#pg'), { genre: id, order: 'popular' }, 'genre');
}
function search(q) {
  const input = $('#q'); if (document.activeElement !== input) input.value = q;
  if (!q.trim()) { view.innerHTML = `<h1>Search</h1><p class="empty" style="padding:0 0 20px;text-align:left">Find songs, artists and albums.</p><div class="gtiles">${S.genres.map(g => `<a class="gtile" href="#/genre/${enc(g.id)}" style="background:linear-gradient(145deg,hsl(${g.hue} 80% 55%),hsl(${g.hue + 40} 75% 30%))">${esc(g.name)}</a>`).join('')}</div>`; return; }
  view.innerHTML = `<h1>Results for “${esc(q)}”</h1><div id="pg"></div>`; paged($('#pg'), { q }, 'search');
}
async function paged(box, params, key) {
  const tok = navTok; let off = 0, done = false, busy = false; const all = []; lists[key] = all;
  box.innerHTML = '<div class="rows"></div><div class="sentinel"></div>';
  const rowsEl = $('.rows', box), sent = $('.sentinel', box);
  const io = new IntersectionObserver(es => es[0].isIntersecting && load(), { root: $('#main'), rootMargin: '400px' });
  async function load() {
    if (busy || done || tok !== navTok) return; busy = true;
    try {
      const r = await api('/api/tracks?' + new URLSearchParams({ ...params, offset: off, limit: 30 }));
      if (tok !== navTok) return;
      const start = all.length; all.push(...r.tracks); off += r.tracks.length;
      rowsEl.insertAdjacentHTML('beforeend', r.tracks.map((t, i) => row(t, key, start + i)).join(''));
      if (!r.hasMore || !r.tracks.length) { done = true; io.disconnect(); if (!all.length) box.innerHTML = '<div class="empty">No songs found.</div>'; }
    } catch { done = true; box.insertAdjacentHTML('beforeend', '<div class="empty">Couldn’t load songs.</div>'); }
    busy = false;
  }
  io.observe(sent); load();
}
function library() {
  view.innerHTML = `<h1>Library</h1>
  <div class="btns" style="margin:-6px 0 24px"><button class="btn" data-a="newpl">${ic('plus')}New Playlist</button></div>
  ${S.playlists.length ? `<section class="shelf"><h2>Playlists</h2><div class="scroller">${S.playlists.map(p => `<a class="card" href="#/playlist/${p.id}"><div class="cart" style="background:linear-gradient(145deg,hsl(${p.hue} 80% 55%),hsl(${p.hue + 50} 75% 28%));display:grid;place-items:center">${ic('queue')}</div><b>${esc(p.name)}</b><span>${p.tracks.length} songs</span></a>`).join('')}</div></section>` : ''}
  <section class="shelf"><h2>Liked Songs</h2>${S.liked.length ? `<div class="btns" style="margin:0 0 10px"><button class="btn" data-a="playall" data-k="liked">${ic('play', 'f')}Play</button><button class="btn g" data-a="shuffleall" data-k="liked">${ic('shuffle')}Shuffle</button></div>` + rows(S.liked, 'liked') : '<div class="empty" style="text-align:left;padding:0">Tap the heart on any song to save it here.</div>'}</section>
  ${S.recent.length ? `<section class="shelf"><h2>Recently Played</h2>${rows(S.recent, 'recentL')}</section>` : ''}`;
}
function playlist(id) {
  const p = S.playlists.find(x => x.id === id); if (!p) { location.hash = '#/library'; return; }
  view.innerHTML = `<div class="hero" style="--h:${p.hue}"><div class="cover">${ic('queue')}</div><div><h1 style="margin:0">${esc(p.name)}</h1><div style="color:var(--fg2)">${p.tracks.length} songs</div>
  <div class="btns"><button class="btn" data-a="playall" data-k="pl">${ic('play', 'f')}Play</button><button class="btn g" data-a="shuffleall" data-k="pl">${ic('shuffle')}Shuffle</button><button class="btn g" data-a="renamepl" data-id="${p.id}">Rename</button><button class="btn g" data-a="delpl" data-id="${p.id}">Delete</button></div></div></div>
  ${p.tracks.length ? rows(p.tracks, 'pl') : '<div class="empty">Add songs from the ⋯ menu on any track.</div>'}`;
}

/* ---------- menus / modal ---------- */
function closeMenu() { $$('.menu').forEach(m => m.remove()); }
function openMenu(t, anchor, sub) {
  closeMenu(); const m = document.createElement('div'); m.className = 'menu glass';
  const item = (a, label, extra = '') => `<button data-m="${a}" ${extra}>${label}</button>`;
  if (sub === 'pl') {
    m.innerHTML = item('newpl', ic('plus') + 'New Playlist…') + (S.playlists.length ? '<hr>' : '') + S.playlists.map(p => item('addpl', esc(p.name), `data-pid="${p.id}"`)).join('');
  } else {
    m.innerHTML = item('playnext', 'Play Next') + item('queue', 'Add to Queue') + item('like', isLiked(t.id) ? 'Remove from Liked' : 'Add to Liked') + item('pl', 'Add to Playlist…') +
      (t.canDownload ? item('dl', ic('download') + 'Download') : '') + (t.genre ? '<hr>' + item('genre', 'More ' + esc(t.genre)) : '');
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  m.style.top = Math.max(8, Math.min(innerHeight - h - 8, r.bottom + 4)) + 'px';
  m.onclick = async e => {
    const b = e.target.closest('[data-m]'); if (!b) return; const a = b.dataset.m;
    if (a === 'pl') return openMenu(t, anchor, 'pl');
    closeMenu();
    if (a === 'playnext') { S.queue.splice(S.idx + 1, 0, t); computeNext(); toast('Playing next'); }
    else if (a === 'queue') { S.queue.push(t); if (S.nextIdx < 0) computeNext(); toast('Added to queue'); renderQueueIfOpen(); }
    else if (a === 'like') toggleLike(t);
    else if (a === 'dl') download(t);
    else if (a === 'genre') location.hash = '#/genre/' + enc(t.genre);
    else if (a === 'newpl') { const p = await newPlaylist(); if (p) addToPlaylist(p, t); }
    else if (a === 'addpl') addToPlaylist(S.playlists.find(p => p.id === b.dataset.pid), t);
  };
}
function addToPlaylist(p, t) { if (!p) return; if (!p.tracks.some(x => x.id === t.id)) p.tracks.push(strip(t)); savePlaylists(); toast(`Added to ${p.name}`); if (location.hash === '#/playlist/' + p.id) route(); }
function ask(title, value = '', ok = 'Save') {
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<form class="box glass"><h3>${esc(title)}</h3><input maxlength="60" value="${esc(value)}" placeholder="Name" required><div class="btns"><button type="button" class="btn g" data-x>Cancel</button><button class="btn">${ok}</button></div></form>`;
    document.body.append(m); const inp = $('input', m); inp.focus(); inp.select();
    const done = v => { m.remove(); res(v); };
    $('[data-x]', m).onclick = () => done(null); m.onclick = e => e.target === m && done(null);
    $('form', m).onsubmit = e => { e.preventDefault(); done(inp.value.trim() || null); };
  });
}
async function newPlaylist() {
  const name = await ask('New Playlist', '', 'Create'); if (!name) return null;
  const p = { id: rnd().slice(0, 10), name, hue: Math.floor(Math.random() * 360), tracks: [] };
  S.playlists.push(p); savePlaylists(); return p;
}

function download(t) {
  t = t || track(); if (!t) return;
  if (!t.canDownload) return toast('Download isn’t available for this track');
  const a = document.createElement('a'); a.href = '/api/download/' + enc(t.id); a.download = ''; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove();
  bumpProfile(t, 2); toast(`Downloading “${t.title}”`);
}

/* ---------- events ---------- */
function ctl(c) {
  const t = track();
  if (c === 'play') toggle(); else if (c === 'next') next(); else if (c === 'prev') prev();
  else if (c === 'shuffle') { S.shuffle = !S.shuffle; store.set('shuffle', S.shuffle); syncModes(); computeNext(); toast('Shuffle ' + (S.shuffle ? 'on' : 'off')); }
  else if (c === 'repeat') { S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat]; store.set('repeat', S.repeat); syncModes(); computeNext(); toast('Repeat: ' + S.repeat); }
  else if (c === 'like' && t) toggleLike(t);
  else if (c === 'download') download(t);
  else if (c === 'lyrics') openNP('lyrics'); else if (c === 'queue') openNP('queue');
  else if (c === 'autoplay') { S.autoplay = !S.autoplay; store.set('autoplay', S.autoplay); renderQueue(); if (S.autoplay) computeNext(); }
}
document.addEventListener('click', async e => {
  if (!e.target.closest('.menu')) closeMenu();
  const c = e.target.closest('[data-c]'); if (c) return ctl(c.dataset.c);
  const a = e.target.closest('[data-a]'), el = e.target.closest('.row,.card');
  if (a && !el) {
    const k = a.dataset.k, act = a.dataset.a;
    if (act === 'newpl') { const p = await newPlaylist(); if (p) { if (location.hash === '#/library') route(); } }
    else if (act === 'playall' || act === 'shuffleall') { const l = k === 'pl' ? S.playlists.find(p => '#/playlist/' + p.id === location.hash)?.tracks : S.liked; if (l && l.length) { if (act === 'shuffleall') { S.shuffle = true; store.set('shuffle', true); } playList(l, act === 'shuffleall' ? Math.floor(Math.random() * l.length) : 0); } }
    else if (act === 'renamepl') { const p = S.playlists.find(x => x.id === a.dataset.id), n = await ask('Rename Playlist', p.name); if (n) { p.name = n; savePlaylists(); route(); } }
    else if (act === 'delpl') { S.playlists = S.playlists.filter(x => x.id !== a.dataset.id); savePlaylists(); location.hash = '#/library'; toast('Playlist deleted'); }
    return;
  }
  if (!el) return;
  const t = lists[el.dataset.k]?.[+el.dataset.i]; if (!t) return;
  if (a) { if (a.dataset.a === 'like') toggleLike(t); else if (a.dataset.a === 'menu') { e.stopPropagation(); openMenu(t, a); } return; }
  if (el.dataset.k === 'queue') return load(+el.dataset.i);
  playList(lists[el.dataset.k], +el.dataset.i);
});
document.addEventListener('keydown', e => {
  if (e.target.matches('input:not([type=range]),textarea') || e.metaKey || e.ctrlKey) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.key === ' ') { e.preventDefault(); toggle(); }
  else if (e.key === 'ArrowRight') { cur.currentTime = Math.min((cur.duration || 1e9), cur.currentTime + 10); }
  else if (e.key === 'ArrowLeft') { cur.currentTime = Math.max(0, cur.currentTime - 10); }
  else if (e.key === 'n' || e.key === 'N') next(); else if (e.key === 'p' || e.key === 'P') prev();
  else if (e.key === 'l' || e.key === 'L') { const t = track(); if (t) toggleLike(t); }
  else if (e.key === 'm' || e.key === 'M') setVol(S.vol > 0 ? 0 : 0.9);
  else if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
  else if (e.key === 'Escape') { closeMenu(); closeNP(); }
});
let qt; $('#q').addEventListener('input', e => {
  clearTimeout(qt); const v = e.target.value;
  qt = setTimeout(() => { const h = '#/search/' + enc(v); if (location.hash.startsWith('#/search')) { history.replaceState(null, '', h); route(); } else location.hash = h; }, 260);
});

/* ---------- router ---------- */
const routes = [[/^#\/home$/, home, 'home'], [/^#\/browse$/, browse, 'browse'], [/^#\/search\/?(.*)$/, search, 'search'], [/^#\/genre\/(.+)$/, genre, 'browse'], [/^#\/library$/, library, 'library'], [/^#\/playlist\/(.+)$/, playlist, 'library']];
function route() {
  const h = location.hash || '#/home';
  for (const [re, fn, nav] of routes) {
    const m = re.exec(h); if (!m) continue;
    navTok++; $('#main').scrollTop = 0; closeMenu();
    $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
    view.style.animation = 'none'; void view.offsetWidth; view.style.animation = '';
    fn(...m.slice(1).map(decodeURIComponent)); return;
  }
  location.hash = '#/home';
}
window.addEventListener('hashchange', route);

/* ---------- live presence ---------- */
const vid = store.get('vid', null) || (() => { const v = rnd(); store.set('vid', v); return v; })();
const sid = rnd();
function hb() { post('/api/hb', { sid, vid, listening: !cur.paused && !cur.ended && !!track() }); }
setInterval(hb, 10000);
document.addEventListener('visibilitychange', hb);
addEventListener('pagehide', () => navigator.sendBeacon && navigator.sendBeacon('/api/bye', new Blob([JSON.stringify({ sid })], { type: 'application/json' })));

/* ---------- boot ---------- */
(async () => {
  renderSidebarPlaylists(); syncModes();
  try { S.genres = await api('/api/genres'); } catch { }
  hb(); route();
})();
})();
