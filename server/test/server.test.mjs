// Start: node --test server/test/server.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { slots, holiday } from '../regeln.mjs';

const BIN = path.resolve(import.meta.dirname, '../werkpult.mjs'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'werkpult-'));
const PORT = 18000 + process.pid % 1000, env = { ...process.env, WERKPULT_DATA: dir, WERKPULT_DEV: '1', WERKPULT_PROXY: '1', PORT: String(PORT), NODE_OPTIONS: '--disable-warning=ExperimentalWarning' };
const cli = (...a) => { const r = spawnSync(process.execPath, [BIN, ...a], { env, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const pwOf = s => s.match(/Kennwort: (\S+)/)[1];
let srv;
const up = () => new Promise((ok, no) => { srv = spawn(process.execPath, [BIN], { env }); srv.stdout.on('data', d => /läuft/.test(d) && ok()); srv.stderr.on('data', d => console.error(String(d))); srv.on('exit', c => c && no(new Error('exit ' + c))); });
const down = () => new Promise(ok => { srv.on('exit', ok); srv.kill('SIGTERM'); });

/* Kleiner Browser-Ersatz mit Cookie */
const client = (host = 'a.test', ip = '10.0.0.' + (Math.random() * 250 | 0)) => {
  let ck = '';
  return async (p, body, o = {}) => {
    const http = await import('node:http');
    return new Promise((ok, no) => {
      const raw = Buffer.isBuffer(body), q = http.request({ port: PORT, path: '/api/' + p, method: o.method || (body === undefined ? 'GET' : 'POST'), headers: { Host: host, 'X-Forwarded-For': '6.6.6.6, ' + ip, ...(ck ? { Cookie: ck } : {}), ...(body === undefined ? {} : { 'X-Werkpult': '1', 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...o.headers } }, r => {
        const a = []; r.on('data', b => a.push(b)); r.on('end', () => { const c = r.headers['set-cookie']?.[0].split(';')[0]; if (c) ck = c; const b = Buffer.concat(a); let j; try { j = JSON.parse(b); } catch { } ok({ st: r.statusCode, j, b, h: r.headers }); });
      });
      q.on('error', no); q.end(body === undefined ? undefined : raw ? body : JSON.stringify(body));
    });
  };
};
const login = async (c, u, pw) => c('login', { login: u, pw });
const op = (c, i, b, d) => ({ c, i, b, d: d && { id: i, ...d } });
const re = (no = '2026-1') => ({ typ: 're', no, date: '2026-03-02', sd: '2026-03-02', it: [{ t: 'Öl', q: 1, p: 10 }], dr: 0, vr: 20, st: 'offen', vid: 'v1' });
let chef, team, other;

before(async () => {
  const a = pwOf(cli('add', '--host=a.test', '--name=A', '--login=Chef').out), b = pwOf(cli('add', '--host=b.test', '--name=B', '--login=chef').out);
  await up(); chef = client(); team = client(); other = client('b.test');
  assert.equal((await login(chef, 'chef', a)).st, 200);
  assert.equal((await chef('ops', { ops: [op('K', 'k0', 0, {})] })).st, 403, 'erst neues Kennwort');
  assert.equal((await chef('pw', { alt: a, neu: 'kurz' })).st, 400);
  assert.equal((await chef('pw', { alt: a, neu: 'geheim-geheim-1' })).st, 200);
  await login(other, 'chef', b); await other('pw', { alt: b, neu: 'geheim-geheim-2' });
  const u = await chef('users', { login: 'emre', name: 'Emre', role: 'team' });
  await login(team, 'emre', u.j.pw); await team('pw', { alt: u.j.pw, neu: 'geheim-geheim-3' });
});
after(async () => { await down(); fs.rmSync(dir, { recursive: true, force: true }); });

test('Ohne Anmeldung nur öffentliche Daten', async () => {
  const g = client(), s = await g('state');
  assert.equal(s.j.me, null); assert.deepEqual(Object.keys(s.j.site).sort(), ['C', 'L', 'T', 'W']); assert.equal(s.j.site.W.iban, undefined);
  assert.equal((await g('ops', { ops: [] })).st, 401); assert.equal((await g('export')).st, 401); assert.equal((await g('users')).st, 401); assert.equal((await g('file/abc')).st, 401);
  assert.equal((await chef('ops', { ops: [op('K', 'x', 0, {})] }, { headers: { 'X-Werkpult': '' } })).st, 403);
});
test('Speichern, Konflikt, Werkstätten getrennt', async () => {
  const r = await chef('ops', { ops: [op('K', 'k1', 0, { name: 'Kaya' }), op('V', 'v1', 0, { kid: 'k1' })] }); assert.equal(r.st, 200);
  const rev = r.j.recs[0].r;
  assert.equal((await team('ops', { ops: [op('K', 'k1', rev, { name: 'Kaya', tel: '1' })] })).st, 200);
  const c = await chef('ops', { ops: [op('K', 'k1', rev, { name: 'X' }), op('K', 'k9', 0, { name: 'neu' })] });
  assert.equal(c.st, 409); assert.equal(c.j.conflicts[0].d.tel, '1');
  assert(!(await chef('state')).j.recs.some(x => x.i === 'k9'), 'alles oder nichts');
  assert(!(await other('state')).j.recs.some(x => x.c === 'K'));
  const bad = await other('ops', { ops: [op('K', 'k1', 0, { name: 'B-Kunde' })] }); assert.equal(bad.st, 200);
  assert.equal((await chef('state')).j.recs.find(x => x.i === 'k1').d.name, 'Kaya');
});
test('Sitzung gilt nur für die eigene Adresse', async () => {
  const c = client(); await login(c, 'emre', 'geheim-geheim-3'); assert.equal((await c('state')).j.me.name, 'Emre');
  assert.equal((await c('state', undefined, { headers: { Host: 'b.test' } })).j.me, null);
});
test('Rechte der Rolle Team', async () => {
  await chef('ops', { ops: [op('B', 'b1', 0, { from: 'Strom', sum: 5 })] });
  assert(!(await team('state')).j.recs.some(x => x.c === 'B'));
  for (const o of [op('B', 'b2', 0, {}), op('W', 'W', 1, { name: 'x' }), op('K', 'k1', 2, null)]) assert.equal((await team('ops', { ops: [o] })).st, 403);
  assert.equal((await team('users')).st, 403); assert.equal((await team('export')).st, 403);
});
test('Rechnungsnummern fortlaufend, Rechnung und Kassabuch fest', async () => {
  const two = await Promise.all([chef('ops', { ops: [op('R', 'r1', 0, re()), op('X', 'x1', 0, { no: 'K-1', d: '2026-03-02', t: 'Rechnung 2026-1, Kaya', s: 10, rid: 'r1' })] }), team('ops', { ops: [op('R', 'r2', 0, re()), op('X', 'x2', 0, { no: 'K-1', d: '2026-03-02', t: 'Rechnung 2026-1, Kaya', s: 10, rid: 'r2' })] })]);
  assert(two.every(x => x.st === 200));
  const s = (await chef('state')).j.recs, R = s.filter(x => x.c === 'R'), X = s.filter(x => x.c === 'X');
  assert.deepEqual(R.map(x => x.d.no).sort(), ['2026-1', '2026-2']); assert.deepEqual(X.map(x => x.d.no).sort(), ['K-1', 'K-2']);
  for (const x of X) assert(x.d.t.includes(R.find(r => r.i === x.d.rid).d.no), 'Kassatext nennt die richtige Nummer');
  const r1 = R.find(x => x.i === 'r1');
  assert.equal((await chef('ops', { ops: [op('R', 'r1', r1.r, null)] })).st, 422);
  assert.equal((await chef('ops', { ops: [op('R', 'r1', r1.r, { ...r1.d, it: [] })] })).st, 422);
  assert.equal((await chef('ops', { ops: [op('X', 'x1', X.find(x => x.i === 'x1').r, null)] })).st, 422);
  const st = await chef('ops', { ops: [op('R', 'r1', r1.r, { ...r1.d, st: 'storno' })] }); assert.equal(st.st, 200);
  assert.equal((await chef('ops', { ops: [op('R', 'r1', st.j.recs[0].r, { ...r1.d, st: 'offen' })] })).st, 422);
});
test('Dateien: Typ, Größe, Rechte', async () => {
  const pdf = Buffer.from('%PDF-1.4 test');
  assert.equal((await chef('file/b1', pdf, { method: 'PUT' })).st, 200); assert.equal((await chef('file/b1', pdf, { method: 'PUT' })).st, 409);
  assert.equal((await team('file/b1')).st, 404, 'Beleg nicht für Team'); assert.equal((await other('file/b1')).st, 404);
  const g = await chef('file/b1'); assert.deepEqual(g.b, pdf); assert.match(g.h['content-security-policy'], /sandbox/);
  assert.equal((await chef('file/h1', Buffer.from('<script>alert(1)</script>'), { method: 'PUT' })).st, 415);
  assert.equal((await chef('file/..%2fx', pdf, { method: 'PUT' })).st, 400);
});
test('Termin von der Webseite', async () => {
  const w = (await chef('state')).j.recs.find(x => x.c === 'W').d, d = new Date(); let day;
  for (let i = 1; !day; i++) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i), s = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; if (slots(s, w, []).length) day = s; }
  const b = { date: day, time: '09:00', svc: 'Service', name: 'Mia', tel: '0660', note: '<b>' }, g = client();
  assert.equal((await g('public/book', b)).st, 200); const v = await g('public/book', b); assert.equal(v.st, 409); assert.equal(v.j.error, 'voll');
  const pub = (await g('state')).j.site.T; assert.equal(pub.length, 1); assert.equal(pub[0].name, undefined);
  assert.equal((await chef('state')).j.recs.find(x => x.c === 'T').d.name, 'Mia');
  assert.equal((await g('public/book', { ...b, date: '2020-01-02' })).st, 409);
  assert(holiday('2027-03-29')); assert(!holiday('2027-03-30'));
});
test('Bremse beim Anmelden', async () => {
  const g = client('a.test', '9.9.9.9'); let st = [];
  for (let i = 0; i < 10; i++) st.push((await login(g, 'chef', 'falsch')).st);
  assert.deepEqual([st[0], st.at(-1)], [401, 429]);
  assert.equal((await login(client('a.test', '9.9.9.8'), 'chef', 'geheim-geheim-1')).st, 200, 'andere Leitung bleibt frei');
});
test('Gesperrter Benutzer fliegt sofort hinaus', async () => {
  const u = (await chef('users')).j.users.find(u => u.login === 'emre'); await chef('users', { id: u.id, active: false }); assert.equal((await team('state')).j.me, null);
  assert.equal((await chef('users', { id: 1, active: false })).st, 400);
});
test('Export', async () => { const z = await chef('export'); assert.equal(z.b.readUInt32LE(0), 0x04034b50); fs.writeFileSync(path.join(dir, 'e.zip'), z.b); const r = spawnSync('python3', ['-Ic', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(z.namelist())', path.join(dir, 'e.zip')], { encoding: 'utf8' }); if (!r.error) assert.match(r.stdout, /daten\.json.*dateien\/b1\.pdf/); });
test('Sicherung und Rücksicherung', async () => {
  assert.match(cli('backup').out, /Gesichert: \d+ Datensätze, 1 Dateien/); const day = cli('backups').out.trim().split('\n').at(-1);
  await chef('ops', { ops: [op('K', 'spaeter', 0, { name: 'nach der Sicherung' })] }); const ep = (await chef('state')).j.ep;
  assert.match(cli('restore', day).out, /läuft noch/);
  await down(); fs.rmSync(path.join(dir, 'files'), { recursive: true }); fs.writeFileSync(path.join(dir, 'werkpult.db'), 'kaputt'); fs.rmSync(path.join(dir, 'werkpult.db-wal'), { force: true }); fs.rmSync(path.join(dir, 'werkpult.db-shm'), { force: true });
  const r = cli('restore', day); assert.equal(r.code, 0, r.out); await up();
  assert.equal((await chef('state')).j.me, null, 'neu anmelden'); await login(chef, 'chef', 'geheim-geheim-1');
  const s = (await chef('state')).j; assert.notEqual(s.ep, ep); assert(s.recs.some(x => x.i === 'k1')); assert(!s.recs.some(x => x.i === 'spaeter'));
  assert.equal((await chef('file/b1')).b.toString(), '%PDF-1.4 test');
});
