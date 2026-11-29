'use strict';
/* Sonora server — zero dependencies (Node 18+). */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');

const PORT = +process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '022602'; // change in production!
const JAMENDO_ID = process.env.JAMENDO_CLIENT_ID || '';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ROOT = __dirname, PUB = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
const STATS_FILE = path.join(DATA, 'stats.json');

const GENRES = [
  ['pop', 'Pop', 340], ['electronic', 'Electronic', 265], ['hiphop', 'Hip-Hop', 28], ['rock', 'Rock', 8],
  ['lofi', 'Lo-fi', 190], ['ambient', 'Ambient', 215], ['jazz', 'Jazz', 38], ['classical', 'Classical', 48],
  ['folk', 'Folk', 120], ['world', 'World', 160], ['latin', 'Latin', 14], ['reggae', 'Reggae', 95],
  ['rnb', 'R&B', 300], ['metal', 'Metal', 0], ['soundtrack', 'Soundtrack', 230], ['dance', 'Dance', 320]
].map(([id, name, hue]) => ({ id, name, hue }));

/* ---------- catalog ---------- */
const trackCache = new Map(); // id -> internal track (with dl)
let demo = [];
try { demo = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog', 'demo.json'), 'utf8')); } catch { console.warn('No demo catalog. Run: npm run demo'); }
demo.forEach(t => trackCache.set(t.id, t));

const pub = t => ({
  id: t.id, title: t.title, artist: t.artist, album: t.album || '', genre: t.genre || '', duration: t.duration | 0,
  art: t.art, src: t.src, lyrics: t.lyrics || null, license: t.license || '', source: t.source, canDownload: !!t.dl
});

const apiCache = new Map(); // url -> {t, v}
async function jmFetch(params) {
  const u = 'https://api.jamendo.com/v3.0/tracks/?' + new URLSearchParams({
    client_id: JAMENDO_ID, format: 'json', include: 'musicinfo', audiodlformat: 'mp32', imagesize: '600', ...params
  });
  const hit = apiCache.get(u);
  if (hit && Date.now() - hit.t < 5 * 60e3) return hit.v;
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 7000);
  try {
    const r = await fetch(u, { signal: ctl.signal });
    if (!r.ok) throw new Error('jamendo ' + r.status);
    const j = await r.json();
    if (apiCache.size > 500) apiCache.clear();
    apiCache.set(u, { t: Date.now(), v: j });
    return j;
  } finally { clearTimeout(to); }
}
function mapJm(t) {
  const genres = (t.musicinfo && t.musicinfo.tags && t.musicinfo.tags.genres) || [];
  return {
    id: 'jm:' + t.id, title: t.name, artist: t.artist_name, album: t.album_name, duration: t.duration,
    art: (t.image || t.album_image || '').replace(/width=\d+/, 'width=600'), src: t.audio,
    genre: genres[0] || '', dl: t.audiodownload_allowed ? t.audiodownload : '', license: t.license_ccurl || '', source: 'jamendo'
  };
}

async function listTracks({ q, genre, offset, limit, order }) {
  if (JAMENDO_ID) {
    try {
      const p = { limit: String(limit), offset: String(offset), order: order === 'popular' ? 'popularity_week' : (q ? 'relevance' : 'popularity_month') };
      if (q) p.search = q;
      if (genre) p.fuzzytags = genre;
      const j = await jmFetch(p);
      const tracks = (j.results || []).map(mapJm);
      tracks.forEach(t => trackCache.set(t.id, t));
      if (trackCache.size > 200000) { for (const k of trackCache.keys()) { if (!k.startsWith('demo:')) { trackCache.delete(k); break; } } }
      return { tracks: tracks.map(pub), hasMore: tracks.length === limit };
    } catch (e) { console.error('Jamendo error:', e.message); }
  }
  let list = demo.slice();
  if (q) { const s = q.toLowerCase(); list = list.filter(t => `${t.title} ${t.artist} ${t.album} ${t.genre}`.toLowerCase().includes(s)); }
  if (genre) list = list.filter(t => t.genre === genre);
  if (order === 'popular') list.sort((a, b) => (stats.plays[b.id] || 0) - (stats.plays[a.id] || 0));
  return { tracks: list.slice(offset, offset + limit).map(pub), hasMore: offset + limit < list.length };
}

/* ---------- stats ---------- */
let stats = { totalVisitors: 0, totalSessions: 0, totalPlays: 0, totalDownloads: 0, plays: {}, downloads: {}, meta: {}, hours: {}, vids: [] };
try { Object.assign(stats, JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'))); } catch { }
const vset = new Set(stats.vids); stats.vids = [];
const live = new Map(); // sid -> {t, listening}
let dirty = false;
const hourKey = d => new Date(d).toISOString().slice(0, 13);
function bump(field) {
  const k = hourKey(Date.now());
  const h = stats.hours[k] || (stats.hours[k] = { plays: 0, downloads: 0, visits: 0 });
  h[field]++;
  const keys = Object.keys(stats.hours).sort();
  while (keys.length > 24 * 14) delete stats.hours[keys.shift()];
  dirty = true;
}
function save() {
  if (!dirty) return; dirty = false;
  try {
    const out = JSON.stringify({ ...stats, vids: [...vset] });
    fs.writeFileSync(STATS_FILE + '.tmp', out); fs.renameSync(STATS_FILE + '.tmp', STATS_FILE);
  } catch (e) { console.error('save failed', e.message); }
}
setInterval(save, 15000).unref();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { dirty = true; save(); process.exit(0); });

function liveCounts() {
  const now = Date.now(); let online = 0, listening = 0;
  for (const [sid, v] of live) { if (now - v.t > 25000) { live.delete(sid); continue; } online++; if (v.listening) listening++; }
  return { online, listening };
}
const top = (obj, n = 10) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n)
  .map(([id, count]) => ({ id, count, ...(stats.meta[id] || {}) }));
function snapshot() {
  const { online, listening } = liveCounts();
  const hours = [];
  for (let i = 23; i >= 0; i--) { const k = hourKey(Date.now() - i * 3600e3); hours.push({ h: k, ...(stats.hours[k] || { plays: 0, downloads: 0, visits: 0 }) }); }
  return {
    now: Date.now(), online, listening, totalVisitors: stats.totalVisitors, totalSessions: stats.totalSessions,
    totalPlays: stats.totalPlays, totalDownloads: stats.totalDownloads, topPlayed: top(stats.plays), topDownloaded: top(stats.downloads), hours
  };
}

/* ---------- admin auth ---------- */
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const sessions = new Map(); // token -> exp
const attempts = new Map(); // ip -> {n, reset}
const ipOf = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(a => a[0]).map(a => [a[0], a.slice(1).join('=')]));
function isAdmin(req) {
  const t = cookies(req).sonora_admin; const exp = t && sessions.get(t);
  if (!exp) return false; if (exp < Date.now()) { sessions.delete(t); return false; } return true;
}
setInterval(() => { const n = Date.now(); for (const [k, v] of sessions) if (v < n) sessions.delete(k); for (const [k, v] of attempts) if (v.reset < n) attempts.delete(k); }, 60000).unref();

/* ---------- http helpers ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; media-src 'self' https: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};
function json(res, code, obj, extra = {}) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC, ...extra });
  res.end(b);
}
function readBody(req, max = 10000) {
  return new Promise((ok, no) => {
    let d = '', n = 0;
    req.on('data', c => { n += c.length; if (n > max) { no(new Error('too big')); req.destroy(); } else d += c; });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { ok({}); } });
    req.on('error', no);
  });
}
const gzCache = new Map();
function serveFile(req, res, fp, extra = {}) {
  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, SEC); return res.end('Not found'); }
    const ext = path.extname(fp).toLowerCase(); const type = MIME[ext] || 'application/octet-stream';
    const etag = 'W/"' + st.size + '-' + st.mtimeMs.toString(36) + '"';
    const h = { 'Content-Type': type, ETag: etag, 'Accept-Ranges': 'bytes', 'Cache-Control': ext === '.html' ? 'no-cache' : (ext === '.js' || ext === '.css') ? 'no-cache' : 'public, max-age=86400', ...SEC, ...extra };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
    const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (range && (range[1] || range[2])) {
      let s, e;
      if (range[1] === '') { s = Math.max(0, st.size - +range[2]); e = st.size - 1; } else { s = +range[1]; e = range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1; }
      if (s > e || s >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size, ...SEC }); return res.end(); }
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${s}-${e}/${st.size}`, 'Content-Length': e - s + 1 });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(fp, { start: s, end: e }).pipe(res);
    }
    const compressible = /^(text|application\/(json|javascript)|image\/svg)/.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (compressible) {
      const c = gzCache.get(fp);
      const send = buf => { res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': buf.length }); res.end(req.method === 'HEAD' ? undefined : buf); };
      if (c && c.etag === etag) return send(c.buf);
      return fs.readFile(fp, (e2, data) => { if (e2) { res.writeHead(500); return res.end(); } const buf = zlib.gzipSync(data); gzCache.set(fp, { etag, buf }); send(buf); });
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(fp).pipe(res);
  });
}

const ID_RE = /^(demo|jm):[\w-]{1,40}$/;
const SID_RE = /^[\w-]{8,64}$/;
const sseClients = new Set();
setInterval(() => {
  if (!sseClients.size) return;
  const msg = 'data: ' + JSON.stringify(snapshot()) + '\n\n';
  for (const c of sseClients) c.write(msg);
}, 2000).unref();

async function handle(req, res) {
  const url = new URL(req.url, 'http://x'); const p = url.pathname; const m = req.method;
  const qs = url.searchParams;

  if (p.startsWith('/api/')) {
    if (p === '/api/genres') return json(res, 200, GENRES, { 'Cache-Control': 'public, max-age=3600' });
    if (p === '/api/config') return json(res, 200, { source: JAMENDO_ID ? 'jamendo' : 'demo' });

    if (p === '/api/tracks') {
      const r = await listTracks({
        q: (qs.get('q') || '').slice(0, 100).trim(), genre: (qs.get('genre') || '').slice(0, 40),
        offset: Math.max(0, Math.min(10000, +qs.get('offset') || 0)), limit: Math.max(1, Math.min(60, +qs.get('limit') || 30)),
        order: qs.get('order') === 'popular' ? 'popular' : ''
      });
      return json(res, 200, r, { 'Cache-Control': 'public, max-age=30' });
    }

    if (p === '/api/hb' && m === 'POST') {
      const b = await readBody(req);
      if (!SID_RE.test(b.sid) || !SID_RE.test(b.vid)) return json(res, 400, {});
      if (!vset.has(b.vid)) { vset.add(b.vid); stats.totalVisitors++; dirty = true; }
      if (!live.has(b.sid)) { stats.totalSessions++; bump('visits'); }
      live.set(b.sid, { t: Date.now(), listening: !!b.listening });
      return json(res, 200, { ok: 1 });
    }
    if (p === '/api/bye' && m === 'POST') { const b = await readBody(req); if (SID_RE.test(b.sid)) live.delete(b.sid); return json(res, 200, {}); }

    if (p === '/api/play' && m === 'POST') {
      const b = await readBody(req); const id = String(b.id || '');
      if (!ID_RE.test(id)) return json(res, 400, {});
      const t = trackCache.get(id);
      if (t) stats.meta[id] = { title: t.title, artist: t.artist, art: t.art };
      else if (Object.keys(stats.meta).length < 50000) {
        const art = String(b.art || '');
        stats.meta[id] = { title: String(b.title || '').slice(0, 120), artist: String(b.artist || '').slice(0, 120), art: /^(https:\/\/|\/)/.test(art) ? art.slice(0, 300) : '' };
      }
      stats.plays[id] = (stats.plays[id] || 0) + 1; stats.totalPlays++; bump('plays');
      return json(res, 200, { ok: 1 });
    }

    let mm;
    if ((mm = /^\/api\/download\/(.+)$/.exec(p))) {
      const id = decodeURIComponent(mm[1]); const t = ID_RE.test(id) && trackCache.get(id);
      if (!t || !t.dl) return json(res, 404, { error: 'Download not available for this track.' });
      stats.downloads[id] = (stats.downloads[id] || 0) + 1; stats.totalDownloads++; bump('downloads');
      if (t.source === 'demo') {
        const ext = path.extname(t.dl) || '.wav';
        const name = (t.artist + ' - ' + t.title).replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 120) + ext;
        const fp = path.join(PUB, t.dl);
        if (!fp.startsWith(PUB + path.sep)) return json(res, 400, {});
        return serveFile(req, res, fp, { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name) });
      }
      res.writeHead(302, { Location: t.dl, ...SEC }); return res.end();
    }

    /* admin */
    if (p === '/api/admin/login' && m === 'POST') {
      const ip = ipOf(req); const a = attempts.get(ip) || { n: 0, reset: Date.now() + 10 * 60e3 };
      if (a.n >= 5) return json(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
      const b = await readBody(req, 1000);
      const ok = crypto.timingSafeEqual(sha(b.password || ''), sha(ADMIN_PASSWORD));
      if (!ok) { a.n++; attempts.set(ip, a); return json(res, 401, { error: 'Incorrect password.' }); }
      attempts.delete(ip);
      const token = crypto.randomBytes(32).toString('hex'); sessions.set(token, Date.now() + 12 * 3600e3);
      const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
      return json(res, 200, { ok: 1 }, { 'Set-Cookie': `sonora_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
    }
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return json(res, 401, { error: 'unauthorized' });
      if (p === '/api/admin/logout') { sessions.delete(cookies(req).sonora_admin); return json(res, 200, {}, { 'Set-Cookie': 'sonora_admin=; Max-Age=0; Path=/' }); }
      if (p === '/api/admin/stats') return json(res, 200, snapshot());
      if (p === '/api/admin/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...SEC });
        res.write('retry: 3000\n\ndata: ' + JSON.stringify(snapshot()) + '\n\n');
        sseClients.add(res); req.on('close', () => sseClients.delete(res)); return;
      }
    }
    return json(res, 404, { error: 'not found' });
  }

  if (m !== 'GET' && m !== 'HEAD') { res.writeHead(405); return res.end(); }
  let fp = p === '/' ? '/index.html' : p === '/admin' ? '/admin.html' : decodeURIComponent(p);
  fp = path.normalize(path.join(PUB, fp));
  if (!fp.startsWith(PUB + path.sep) && fp !== PUB) { res.writeHead(403); return res.end(); }
  if (/[\\/]\./.test(path.relative(PUB, fp))) { res.writeHead(404); return res.end(); }
  serveFile(req, res, fp);
}

http.createServer((req, res) => {
  handle(req, res).catch(e => { console.error(e); if (!res.headersSent) json(res, 500, { error: 'server error' }); else res.end(); });
}).listen(PORT, () => {
  console.log(`Sonora running on http://localhost:${PORT}  (catalog: ${JAMENDO_ID ? 'Jamendo' : 'demo'})`);
  if (ADMIN_PASSWORD === '022602') console.log('NOTE: using default admin password. Set ADMIN_PASSWORD env var for production.');
});
