#!/usr/bin/env node
// Werkpult-Server: liefert Webseite und Panel aus, speichert die Daten mehrerer Werkstätten.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DATA, filePath, openDb, tx, hashPw, checkPw, newPw, sha, addWorkshop, backup, backups, restore } from './db.mjs';
import { COLS, mayRead, mayWrite, check, nextNo, slots, offer, publicSite, iso } from './regeln.mjs';
import { zip } from './zip.mjs';
import { anbind } from './anbind.mjs';

process.env.TZ ||= 'Europe/Vienna';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV = process.env.WERKPULT_DEV === '1', PROXY = process.env.WERKPULT_PROXY === '1';
const PORT = +(process.env.PORT || 8080), BIND = process.env.WERKPULT_BIND || '127.0.0.1';
const DAY = 864e5, LIFE = 14 * DAY, COOKIE = DEV ? 'wp' : '__Host-wp';

class Err extends Error { constructor(st, code, x = {}) { super(code); this.st = st; this.body = { error: code, ...x }; } }

/* ---------- Bremse gegen Durchprobieren und Spam ---------- */
const hits = new Map();
const over = (k, max, ms) => { const n = Date.now(), a = (hits.get(k) || []).filter(t => n - t < ms); hits.set(k, a); return a.length >= max; };
const hit = k => { const a = hits.get(k) || []; a.push(Date.now()); hits.set(k, a); };
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.some(t => n - t < DAY)) hits.delete(k); }, 36e5).unref();

function serve() {
  const db = openDb(), Q = {};
  const q = s => Q[s] ||= db.prepare(s);
  const log = (ws, uid, op, col = null, rid = null) => q('INSERT INTO log(ws,ts,uid,op,col,rid) VALUES(?,?,?,?,?,?)').run(ws, new Date().toISOString(), uid, op, col, rid);
  const all = (ws, col) => q('SELECT json FROM rec WHERE ws=? AND col=? AND json IS NOT NULL ORDER BY cr').all(ws, col).map(r => JSON.parse(r.json));
  const W = ws => JSON.parse(q("SELECT json FROM rec WHERE ws=? AND col='W' AND id='W'").get(ws).json);
  const today = () => iso(new Date());
  let lastBackup = null;

  const wsOf = req => {
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, ''), w = q('SELECT id,seq,ep FROM ws WHERE host=?').get(host);
    if (w) return w;
    const a = q('SELECT id,seq,ep FROM ws LIMIT 2').all();
    if (a.length === 1) return a[0];
    throw new Err(404, 'unbekannte-adresse');
  };
  const ipOf = req => PROXY ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() || 'proxy' : req.socket.remoteAddress;
  const cookie = req => String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) || '';
  const setCookie = (res, v, age) => res.setHeader('Set-Cookie', `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${DEV ? '' : '; Secure'}`);
  const userOf = (req, res, ws) => {
    const t = cookie(req); if (!t) return null;
    const h = sha(t), s = q('SELECT s.exp,u.id,u.login,u.name,u.role,u.tmp FROM sess s JOIN users u ON u.id=s.uid WHERE s.h=? AND u.ws=? AND u.active=1').get(h, ws);
    if (!s || s.exp < Date.now()) return null;
    if (s.exp - Date.now() < LIFE - DAY) { q('UPDATE sess SET exp=? WHERE h=?').run(Date.now() + LIFE, h); setCookie(res, t, LIFE / 1000); }
    return s;
  };
  const newSess = (res, uid) => { const t = randomBytes(32).toString('base64url'); q('DELETE FROM sess WHERE exp<?').run(Date.now()); q('INSERT INTO sess(h,uid,exp) VALUES(?,?,?)').run(sha(t), uid, Date.now() + LIFE); setCookie(res, t, LIFE / 1000); };

  const body = (req, max) => new Promise((ok, no) => {
    const a = []; let n = 0;
    req.on('data', b => { n += b.length; if (n > max) { no(new Err(413, 'zu-gross')); req.pause(); } else a.push(b); });
    req.on('end', () => ok(Buffer.concat(a))); req.on('error', no); req.on('aborted', () => no(new Err(400, 'abgebrochen')));
  });
  const json = async (req, max = 64e3) => {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Err(415, 'json');
    let x; try { x = JSON.parse(await body(req, max)); } catch (e) { throw e instanceof Err ? e : new Err(400, 'json'); }
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Err(400, 'json');
    return x;
  };
  const str = (v, max, need) => { const s = String(typeof v === 'string' ? v : '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim(); if (need && !s || s.length > max) throw new Err(400, 'eingabe'); return s; };

  const meOf = u => ({ id: u.id, login: u.login, name: u.name, role: u.role, tmp: u.tmp, ...(u.role === 'chef' ? { backup: lastBackup } : {}), ...(u.ws ? { co: ext.flags(u.ws) } : {}) });

  const put = (ws, col, id, d) => {
    const { seq } = q('UPDATE ws SET seq=seq+1 WHERE id=? RETURNING seq').get(ws);
    q('INSERT INTO rec(ws,col,id,rev,cr,json) VALUES(?,?,?,?,?,?) ON CONFLICT(ws,col,id) DO UPDATE SET rev=excluded.rev,json=excluded.json').run(ws, col, id, seq, seq, d === null ? null : JSON.stringify(d));
    return seq;
  };

  /* Alle Änderungen eines Tastendrucks gelten zusammen oder gar nicht */
  const ops = (ws, u, list) => tx(db, () => {
    if (!Array.isArray(list) || !list.length || list.length > 5000) throw new Err(400, 'ops');
    const conflicts = [], out = [], ren = {}, seen = new Set(), w = W(ws);
    const cur = list.map(o => {
      if (!o || !COLS.includes(o.c) || !/^[A-Za-z0-9_-]{1,40}$/.test(o.i) || o.c === 'W' && (o.i !== 'W' || !o.d)) throw new Err(400, 'ops');
      if (o.d !== null && (typeof o.d !== 'object' || Array.isArray(o.d) || o.d.id !== o.i)) throw new Err(400, 'ops');
      if (!mayWrite(u.role, o.c, o.d === null)) throw new Err(403, 'recht', { c: o.c, i: o.i });
      if (seen.has(o.c + o.i)) throw new Err(400, 'ops'); seen.add(o.c + o.i);
      const r = q('SELECT rev,json FROM rec WHERE ws=? AND col=? AND id=?').get(ws, o.c, o.i);
      if ((r?.rev || 0) !== (o.b || 0)) conflicts.push({ c: o.c, i: o.i, r: r?.rev || 0, d: r?.json ? JSON.parse(r.json) : null });
      return r?.json ? JSON.parse(r.json) : null;
    });
    if (conflicts.length) throw new Err(409, 'konflikt', { conflicts });
    list.forEach((o, n) => { const e = check(o.c, cur[n], o.d) || ext.fest(ws, o.c, cur[n], o.d); if (e) throw new Err(422, e, { c: o.c, i: o.i }); });
    // Belege zuerst, damit ihre Nummer im Kassatext stimmt
    const order = [...list.keys()].sort((a, b) => (list[a].c === 'X') - (list[b].c === 'X'));
    for (const n of order) {
      const o = list[n], d = o.d; let ch = false;
      if (d && !cur[n]) {
        if (o.c === 'X' && ren[d.rid]) { const t = String(d.t).replace(ren[d.rid][0], ren[d.rid][1]); if (t !== d.t) { d.t = t; ch = true; } }
        const no = nextNo(o.c, d, ['O', 'X', 'R'].includes(o.c) ? all(ws, o.c) : [], w);
        if (no && no !== d.no) { ren[o.i] = [d.no, no]; d.no = no; ch = true; }
      }
      const r = put(ws, o.c, o.i, d); ext.after(ws, o.c, cur[n], d); out.push({ c: o.c, i: o.i, r, ...(ch ? { d } : {}) });
      log(ws, u.id, d === null ? 'del' : cur[n] ? 'upd' : 'new', o.c, o.i);
    }
    return out;
  });

  const ext = anbind({ db, q, tx, put, all, log, today, W, Err, DEV, PORT: () => PORT });

  /* ---------- Dateien: nur Bilder und PDF, Typ am Inhalt geprüft ---------- */
  const sniff = b => b.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png' : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : '';
  const canFile = (ws, u, f) => u.role === 'chef' || f.uid === u.id || !!q("SELECT 1 FROM rec WHERE ws=? AND col='F' AND id=? AND json IS NOT NULL").get(ws, f.id);

  const api = async (req, res, p) => {
    const ws = wsOf(req), get = req.method === 'GET';
    if (p === 'hook/sumup' && !get) {
      const k = 'h' + ipOf(req); if (over(k, 600, 36e5)) throw new Err(429, 'zu-oft'); hit(k);
      await ext.melden(ws.id, await json(req, 32e3)); return {};
    }
    if (!get && req.headers['x-werkpult'] !== '1') throw new Err(403, 'herkunft');
    const u = userOf(req, res, ws.id), ip = ipOf(req);
    const need = role => { if (!u) throw new Err(401, 'anmelden'); if (u.tmp) throw new Err(403, 'kennwort-aendern'); if (role && u.role !== role) throw new Err(403, 'recht'); };

    if (p === 'state' && get) {
      const since = +new URL(req.url, 'http://x').searchParams.get('since') || 0;
      if (!u || u.tmp) return { me: u && meOf(u), site: publicSite(W(ws.id), all(ws.id, 'L'), all(ws.id, 'C'), all(ws.id, 'T'), today()) };
      const rows = q('SELECT col,id,rev,json FROM rec WHERE ws=? AND rev>? ORDER BY cr').all(ws.id, since).filter(r => mayRead(u.role, r.col) && (since || r.json));
      return { me: meOf({ ...u, ws: ws.id }), ep: ws.ep, seq: ws.seq, recs: rows.map(r => ({ c: r.col, i: r.id, r: r.rev, d: r.json ? JSON.parse(r.json) : null })) };
    }
    if (p === 'ops' && !get) { need(); return { recs: ops(ws.id, u, (await json(req, 24e6)).ops) }; }

    if (p === 'login' && !get) {
      const b = await json(req), login = str(b.login, 80).toLowerCase(), pw = typeof b.pw === 'string' ? b.pw.slice(0, 200) : '', ks = ['l' + ip, `u${ws.id}:${login}:${ip}`, `a${ws.id}:${login}`];
      if (over(ks[0], 30, 9e5) || over(ks[1], 8, 9e5) || over(ks[2], 50, 9e5)) throw new Err(429, 'zu-oft');
      ks.forEach(hit);
      const x = q('SELECT id,login,name,role,pw,tmp FROM users WHERE ws=? AND login=? AND active=1').get(ws.id, login);
      const ok = await checkPw(pw, x?.pw || DUMMY);
      if (!x || !ok) { log(ws.id, x?.id ?? null, 'login-fail'); throw new Err(401, 'falsch'); }
      hits.delete(ks[1]); newSess(res, x.id); log(ws.id, x.id, 'login'); return { me: meOf(x) };
    }
    if (p === 'logout' && !get) { q('DELETE FROM sess WHERE h=?').run(sha(cookie(req))); setCookie(res, '', 0); return {}; }
    if (p === 'pw' && !get) {
      if (!u) throw new Err(401, 'anmelden');
      const b = await json(req), k = 'p' + u.id; if (over(k, 8, 9e5)) throw new Err(429, 'zu-oft');
      const neu = typeof b.neu === 'string' ? b.neu : ''; if (neu.length < 10 || neu.length > 200) throw new Err(400, 'kurz');
      if (!await checkPw(String(b.alt || '').slice(0, 200), q('SELECT pw FROM users WHERE id=?').get(u.id).pw)) { hit(k); throw new Err(403, 'falsch'); }
      if (neu === b.alt) throw new Err(400, 'gleich');
      const h = await hashPw(neu); q('UPDATE users SET pw=?,tmp=0 WHERE id=?').run(h, u.id); q('DELETE FROM sess WHERE uid=?').run(u.id); newSess(res, u.id); log(ws.id, u.id, 'pw'); return {};
    }
    if (p === 'users') {
      need('chef');
      if (get) return { users: q('SELECT id,login,name,role,active,tmp FROM users WHERE ws=? ORDER BY id').all(ws.id) };
      const b = await json(req), id = +b.id || 0;
      if (!id) {
        const login = str(b.login, 60, 1).toLowerCase(), name = str(b.name, 80, 1), role = b.role === 'chef' ? 'chef' : 'team';
        if (!/^[a-z0-9äöüß._@-]{3,60}$/.test(login)) throw new Err(400, 'eingabe');
        if (q('SELECT 1 FROM users WHERE ws=? AND login=?').get(ws.id, login)) throw new Err(409, 'vergeben');
        const pw = newPw(), r = q('INSERT INTO users(ws,login,name,role,pw,created) VALUES(?,?,?,?,?,?)').run(ws.id, login, name, role, await hashPw(pw), new Date().toISOString());
        log(ws.id, u.id, 'user-new', null, String(r.lastInsertRowid)); return { pw };
      }
      const x = q('SELECT id FROM users WHERE id=? AND ws=?').get(id, ws.id); if (!x) throw new Err(404, 'unbekannt');
      if (id === u.id) throw new Err(400, 'selbst');
      if (b.reset) { const pw = newPw(), h = await hashPw(pw); q('UPDATE users SET pw=?,tmp=1 WHERE id=?').run(h, id); q('DELETE FROM sess WHERE uid=?').run(id); log(ws.id, u.id, 'user-reset', null, String(id)); return { pw }; }
      if (typeof b.active === 'boolean') { q('UPDATE users SET active=? WHERE id=?').run(+b.active, id); if (!b.active) q('DELETE FROM sess WHERE uid=?').run(id); log(ws.id, u.id, b.active ? 'user-on' : 'user-off', null, String(id)); }
      return {};
    }
    if (p.startsWith('file/')) {
      need(); const id = p.slice(5); if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Err(400, 'eingabe');
      const f = q('SELECT id,type,size,uid FROM file WHERE ws=? AND id=?').get(ws.id, id);
      if (get) {
        if (!f || !canFile(ws.id, u, f)) throw new Err(404, 'unbekannt');
        res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': f.size, 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff' });
        fs.createReadStream(filePath(ws.id, id)).on('error', () => res.destroy()).pipe(res); return null;
      }
      if (f) throw new Err(409, 'vorhanden');
      const b = await body(req, 25e6), type = sniff(b); if (!type) throw new Err(415, 'typ');
      const to = filePath(ws.id, id); fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      const part = `${to}.${randomBytes(4).toString('hex')}.part`, h = fs.openSync(part, 'w', 0o600); fs.writeSync(h, b); fs.fsyncSync(h); fs.closeSync(h);
      try { q('INSERT INTO file(ws,id,type,size,uid,ts) VALUES(?,?,?,?,?,?)').run(ws.id, id, type, b.length, u.id, Date.now()); } catch { fs.rmSync(part); throw new Err(409, 'vorhanden'); }
      fs.renameSync(part, to); return {};
    }
    if (p === 'export' && get) {
      need('chef'); log(ws.id, u.id, 'export');
      const recs = Object.fromEntries(COLS.map(c => [c, all(ws.id, c)])), fs_ = q('SELECT id,type FROM file WHERE ws=?').all(ws.id);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="werkpult-${today()}.zip"`, 'Cache-Control': 'no-store' });
      await zip(res, (function* () { yield ['daten.json', Buffer.from(JSON.stringify(recs, null, 1))]; for (const f of fs_) yield [`dateien/${f.id}.${{ 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[f.type]}`, fs.readFileSync(filePath(ws.id, f.id))]; })()); return null;
    }

    if (/^(conn|sms|pay)(\/|$)/.test(p)) { need(); const r = await ext.api(p, ws.id, u, get, () => json(req), () => need('chef')); if (r !== undefined) return r; }

    /* ---------- Webseite: Termin und Frage ohne Anmeldung ---------- */
    if ((p === 'public/book' || p === 'public/inq') && !get) {
      const b = await json(req, 16e3), kp = 'b' + ip, kw = 'w' + ws.id;
      if (over(kp, 8, 36e5) || over(kw, 200, DAY)) throw new Err(429, 'zu-oft');
      const id = randomBytes(9).toString('base64url');
      const r = tx(db, () => {
        if (p === 'public/inq') {
          if (!all(ws.id, 'L').some(x => x.id === b.lid && ['aktiv', 'reserviert'].includes(x.st))) throw new Err(404, 'unbekannt');
          put(ws.id, 'A', id, { id, lid: b.lid, name: str(b.name, 100, 1), tel: str(b.tel, 120, 1), msg: str(b.msg, 2000), date: today(), st: 'neu' }); return;
        }
        const w = W(ws.id), s = w.svc.find(s => s.on && s.t === b.svc); if (!s) throw new Err(400, 'eingabe');
        const d = { date: str(b.date, 10, 1), time: str(b.time, 5, 1), svc: s.t, name: str(b.name, 100, 1), tel: str(b.tel, 60, 1), kz: str(b.kz, 20).toUpperCase(), mod: str(b.mod, 80), note: str(b.note, 2000) };
        if (!slots(d.date, w, all(ws.id, 'T')).includes(d.time)) throw new Err(409, 'voll');
        put(ws.id, 'T', id, { id, ...d, st: 'neu', web: 1, lg: ['tr', 'en'].includes(b.lg) ? b.lg : 'de', ...offer(s, all(ws.id, 'C'), today()) });
      });
      hit(kp); hit(kw); log(ws.id, null, 'web', p === 'public/inq' ? 'A' : 'T', id); return r || {};
    }
    throw new Err(404, 'unbekannt');
  };

  /* ---------- Seite und feste Dateien ---------- */
  const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8', gz: 'application/gzip' };
  const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' data: blob: https://api.anthropic.com; worker-src 'self' blob:; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/<meta name="robots"[^>]*>\n/, '').replace(' data-host>', ' data-host data-srv>').replace('/*@server*/', () => fs.readFileSync(path.join(ROOT, 'server/client.js'), 'utf8'));
  const h = s => String(s || '').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const site = (req, res, p) => {
    if (!['GET', 'HEAD'].includes(req.method)) throw new Err(405, 'methode');
    if (p === '') {
      const w = W(wsOf(req).id), b = Buffer.from(page.replace(/<title>.*?<\/title>/, () => `<title>${h(w.name)}</title>`).replace(/(<meta name="description" content=")[^"]*/, (_, a) => a + h(w.p)));
      res.writeHead(200, { 'Content-Type': TYPES.html, 'Content-Length': b.length, 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP }); return res.end(req.method === 'HEAD' ? '' : b);
    }
    if (p === 'panel' || p === 'panel/') { res.writeHead(302, { Location: '/#panel' }); return res.end(); }
    if (!/^(vendor\/|marke\/)?[\w./-]+$/.test(p) || p.includes('..') || !(/^(vendor|marke)\//.test(p) || ['sw.js', 'app.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].includes(p))) throw new Err(404, 'unbekannt');
    const f = path.join(ROOT, p); let st; try { st = fs.statSync(f); } catch { } if (!st?.isFile()) throw new Err(404, 'unbekannt');
    const tag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, hd = { ETag: tag, 'Cache-Control': 'public, max-age=3600' };
    if (req.headers['if-none-match'] === tag) { res.writeHead(304, hd); return res.end(); }
    res.writeHead(200, { ...hd, 'Content-Type': TYPES[p.split('.').at(-1)] || 'application/octet-stream', 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end(); fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  };

  const srv = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Permissions-Policy', 'geolocation=(), microphone=()');
    try {
      let p; try { p = decodeURIComponent(req.url.split('?')[0]).slice(1); } catch { throw new Err(400, 'adresse'); }
      if (p === 'healthz') { db.prepare('SELECT 1').get(); return res.end('ok'); }
      if (p.startsWith('z/')) { const k = 'z' + ipOf(req); if (over(k, 200, 36e5)) throw new Err(429, 'zu-oft'); hit(k); return await ext.zahl(req, res, p.slice(2), () => { const k = 'zp' + ipOf(req); if (over(k, 20, 36e5)) throw new Err(429, 'zu-oft'); hit(k); }); }
      if (!p.startsWith('api/')) return site(req, res, p);
      const r = await api(req, res, p.slice(4));
      if (r) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(r)); }
    } catch (e) {
      if (!(e instanceof Err)) console.error(new Date().toISOString(), req.method, req.url.split('?')[0], e);
      if (res.headersSent) return res.destroy();
      res.writeHead(e.st || 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(e.st === 413 ? { Connection: 'close' } : {}) }); res.end(JSON.stringify(e.body || { error: 'server' }));
    }
  });
  srv.requestTimeout = 12e4; srv.headersTimeout = 15e3;

  /* ---------- Tägliche Pflege: Sicherung, verwaiste Dateien ---------- */
  const care = () => {
    const d = today();
    if (backups().at(-1) !== d) {
      try {
        for (const f of q('SELECT ws,id FROM file WHERE ts<?').all(Date.now() - DAY)) if (!q("SELECT 1 FROM rec WHERE ws=? AND id=? AND col IN('F','B') AND json IS NOT NULL").get(f.ws, f.id)) { q('DELETE FROM file WHERE ws=? AND id=?').run(f.ws, f.id); fs.rmSync(filePath(f.ws, f.id), { force: true }); }
        const i = backup(db, d); console.log(`Sicherung ${d}: ${i.records} Datensätze, ${i.files} Dateien`);
        lastBackup = { d, ok: true };
      } catch (e) { console.error('Sicherung fehlgeschlagen:', e.message); lastBackup = { d: backups().at(-1) || '', ok: false }; }
    } else lastBackup = { d, ok: true };
  };
  ext.tick(); care(); setInterval(care, 36e5).unref();
  srv.listen(PORT, BIND, () => console.log(`Werkpult läuft auf http://${BIND}:${srv.address().port}`));
  const stop = () => { srv.close(() => { db.close(); process.exit(0); }); srv.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
const DUMMY = await hashPw(randomBytes(8).toString('hex'));

/* ---------- Befehle ---------- */
const [cmd = 'start', ...rest] = process.argv.slice(2), opt = Object.fromEntries(rest.filter(a => a.startsWith('--')).map(a => { const i = a.indexOf('='); return [a.slice(2, i), a.slice(i + 1)]; }));
const die = m => { console.error(m); process.exit(1); };
try {
  if (cmd === 'start') serve();
  else if (cmd === 'add') {
    if (!opt.host || !opt.name || !opt.login) die('So: add --host=muster.example.at --name="Kfz Muster" --login=chef [--person="Max Muster"] [--mail=office@example.at]');
    const pw = await addWorkshop(openDb(), { mail: '', ...opt });
    console.log(`Werkstatt angelegt.\nAdresse:  https://${opt.host}/#panel\nBenutzer: ${opt.login.toLowerCase()}\nKennwort: ${pw}  (wird bei der ersten Anmeldung geändert)`);
  } else if (cmd === 'reset') {
    const db = openDb(), u = db.prepare('SELECT u.id FROM users u JOIN ws w ON w.id=u.ws WHERE w.host=? AND u.login=?').get(opt.host || '', (opt.login || '').toLowerCase()); if (!u) die('Benutzer nicht gefunden. So: reset --host=... --login=...');
    const pw = newPw(); db.prepare('UPDATE users SET pw=?,tmp=1,active=1 WHERE id=?').run(await hashPw(pw), u.id); db.prepare('DELETE FROM sess WHERE uid=?').run(u.id); console.log('Neues Kennwort: ' + pw);
  } else if (cmd === 'list') for (const w of openDb().prepare('SELECT host,created FROM ws ORDER BY id').all()) console.log(w.host, w.created.slice(0, 10));
  else if (cmd === 'backup') { const i = backup(openDb(), iso(new Date())); console.log(`Gesichert: ${i.records} Datensätze, ${i.files} Dateien`); }
  else if (cmd === 'backups') console.log(backups().join('\n') || 'Noch keine Sicherung.');
  else if (cmd === 'restore') { const i = restore(rest[0] || ''); console.log(`Eingespielt: ${i.records} Datensätze, ${i.files} Dateien. Alter Stand liegt in ${i.old}`); }
  else die('Befehle: start, add, reset, list, backup, backups, restore JJJJ-MM-TT');
} catch (e) { die(e.message); }
