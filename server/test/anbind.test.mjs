// Start: node --test server/test/anbind.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attrappe } from './dienste-attrappe.mjs';
import { handy, parts, gsm } from '../sms.mjs';

process.env.TZ = 'Europe/Vienna';
const BIN = path.resolve(import.meta.dirname, '../werkpult.mjs'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'werkpult-a-'));
const PORT = 21000 + process.pid % 1000, FP = PORT + 1000, U = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, WERKPULT_DATA: dir, WERKPULT_DEV: '1', PORT: String(PORT), WERKPULT_FAKE: `http://127.0.0.1:${FP}`, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' };
const cli = (...a) => spawnSync(process.execPath, [BIN, ...a], { env, encoding: 'utf8' }).stdout;
let srv, f, chef, team;
const up = () => new Promise(ok => { srv = spawn(process.execPath, [BIN], { env }); srv.stdout.on('data', d => /läuft/.test(d) && ok()); srv.stderr.on('data', d => console.error(String(d))); });
const down = () => new Promise(ok => { srv.on('exit', ok); srv.kill('SIGTERM'); });
const client = () => { let ck = ''; return async (p, b) => { const r = await fetch(`${U}/api/${p}`, { method: b === undefined ? 'GET' : 'POST', headers: { Cookie: ck, ...(b === undefined ? {} : { 'X-Werkpult': '1', 'Content-Type': 'application/json' }) }, body: b && JSON.stringify(b) }); const c = r.headers.get('set-cookie')?.split(';')[0]; if (c) ck = c; return { st: r.status, j: await r.json().catch(() => null) }; }; };
const state = async (c = chef) => { const { j } = await c('state'), m = {}; for (const r of j.recs) (m[r.c] ||= {})[r.i] = { r: r.r, d: r.d }; return m; };
const op = async (c, i, d, who = chef) => { const cur = (await state())[c]?.[i]; return who('ops', { ops: [{ c, i, b: cur?.r || 0, d: d && { id: i, ...d } }] }); };
const until = async (fn, ms = 9000) => { const t = Date.now(); for (;;) { const x = await fn(); if (x) return x; if (Date.now() - t > ms) throw new Error('Zeit abgelaufen: ' + fn); await new Promise(o => setTimeout(o, 150)); } };
const heute = new Date().toLocaleDateString('sv'), re = (id, no, p = 100) => ({ typ: 're', no, date: heute, sd: heute, it: [{ t: 'Öl', q: 1, p }], dr: 0, vr: 20, st: 'offen', vid: 'v1' });
const bez = (r, m) => ({ ...r, st: 'bezahlt', pay: { m, d: heute, s: r.it[0].p } });

before(async () => {
  f = await attrappe(FP); const pw = cli('add', '--host=127.0.0.1', '--name=Kfz Test', '--login=chef').match(/Kennwort: (\S+)/)[1]; await up();
  chef = client(); team = client(); await chef('login', { login: 'chef', pw }); await chef('pw', { alt: pw, neu: 'geheim-geheim-1' });
  const u = (await chef('users', { login: 'emre', name: 'Emre', role: 'team' })).j; await team('login', { login: 'emre', pw: u.pw }); await team('pw', { alt: u.pw, neu: 'geheim-geheim-2' });
  const w = (await state()).W.W.d; await op('W', 'W', { ...w, uid: 'ATU12345675', tel: '01 234' });
  await op('K', 'k1', { name: 'Kaya', tel: '0660 1234567', lg: 'tr', ok: true }); await op('V', 'v1', { kid: 'k1', kz: 'W-1 A', mod: 'Golf', hu: heute.slice(0, 7), rem: '' });
});
after(async () => { await down(); await f.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('Nummern und Textlänge', () => {
  assert.equal(handy('0660 / 123 45 67'), '+436601234567'); assert.equal(handy('+43 (0) 664 1234567'), '+436641234567'); assert.equal(handy('01 5551234'), ''); assert.equal(handy('0171 1234567', 'DE'), '+491711234567'); assert.equal(handy('0090 532 1234567'), '+905321234567'); assert.equal(handy(''), '');
  assert.equal(gsm('ığşİçÄöß'), 'igsIcÄöß'); assert.equal(parts('a'.repeat(160)).parts, 1); assert.equal(parts('a'.repeat(161)).parts, 2); assert.equal(parts('Ж'.repeat(71)).parts, 2);
});
test('Nur der Chef sieht und ändert Verbindungen, Schlüssel kommen nie zurück', async () => {
  assert.equal((await team('conn')).st, 403); assert.equal((await client()('conn')).st, 401); assert.equal((await team('conn/seven', { key: 'x' })).st, 403);
  assert.equal((await chef('conn/seven', { key: 'falsch' })).j.error, 'dienst-schluessel');
  assert.equal((await chef('conn/seven', { key: 'sms-key', from: 'KfzTest', auto: [] })).st, 200); assert.equal((await chef('conn/sumup', { key: 'su-key', mc: 'mctest' })).st, 200);
  const c = await chef('conn'); assert.equal(c.j.seven.geld.n, 12.5); assert.equal(c.j.sumup.reader, 'rdr_1'); assert.ok(!/sms-key|su-key/.test(JSON.stringify(c.j) + JSON.stringify((await chef('state')).j)));
  for (const n of ['werkpult.db', 'werkpult.db-wal']) assert.ok(!fs.readFileSync(path.join(dir, n)).includes('sms-key'), n);
  assert.equal(fs.statSync(path.join(dir, 'schluessel')).mode & 0o777, 0o600); assert.deepEqual((await team('state')).j.me.co.sms, true);
});
test('SMS von Hand: Vorschau, senden, vermerken, nicht doppelt', async () => {
  const d = (await team('sms', { k: 'pk:v1', dry: 1 })).j; assert.equal(d.to, '+436601234567'); assert.match(d.text, /plakali aracinizin/); assert.equal(d.uni, false);
  assert.equal((await team('sms', { k: 'pk:v1', text: d.text })).st, 200); assert.equal(f.z.sms.at(-1).to, '+436601234567'); assert.equal(f.z.sms.at(-1).from, 'KfzTest');
  assert.equal((await team('sms', { k: 'pk:v1', text: d.text })).j.error, 'schon');
  const s = await state(); assert.equal(Object.values(s.N)[0].d.v, 'SMS'); assert.equal(s.V.v1.d.rem, heute);
  await op('K', 'k2', { name: 'Fest', tel: '01 555 12 34', ok: false }); await op('V', 'v2', { kid: 'k2', kz: 'W-2 B', mod: 'Polo', hu: '2030-01' });
  assert.equal((await chef('sms', { k: 'pk:v2', text: 'x' })).j.error, 'kein-handy'); await op('K', 'k2', { name: 'Fest', tel: '0664 1234567', ok: false }); assert.equal((await chef('sms', { k: 'pk:v2', text: 'x' })).j.error, 'einwilligung');
});
test('Auto fertig: SMS geht einmal von selbst, bei Rücknahme gar nicht', async () => {
  const h = new Date().getHours(); if (h < 7 || h > 20) return;
  await chef('conn/seven', { from: 'KfzTest', auto: ['ord'] }); const n = f.z.sms.length, o = { no: 'AU-1', vid: 'v1', st: 'arb', it: [{ t: 'Service', q: 1, p: 229 }], tl: [], date: heute };
  await op('O', 'o1', o); await op('O', 'o1', { ...o, st: 'fertig' }); await until(() => f.z.sms.length === n + 1); assert.match(f.z.sms.at(-1).text, /229,00 EUR/);
  await op('O', 'o1', { ...o, st: 'arb' }); await op('O', 'o1', { ...o, st: 'fertig' }); await op('O', 'o2', { ...o, st: 'fertig' }); await op('O', 'o2', { ...o, st: 'arb' }); await new Promise(o => setTimeout(o, 4500)); assert.equal(f.z.sms.length, n + 1);
});
test('Kein Guthaben: Fehler sichtbar, nichts als gesendet vermerkt', async () => {
  await op('R', 'r0', re('r0', '')); f.z.smsCode = '500'; assert.equal((await chef('sms', { k: 'inv:r0', text: 'x' })).j.error, 'dienst-guthaben'); f.z.smsCode = 0;
  const s = await state(); assert.ok(!Object.values(s.N).some(n => n.d.k === 'inv:r0')); assert.deepEqual((await chef('state')).j.me.co.err, [['seven', 'guthaben']]);
});
test('Zahlungslink: Seite, Klick, Zahlung, Buchung ohne Kassenbeleg', async () => {
  const { url, s } = (await team('pay/link', { rid: 'r0' })).j; assert.equal(s, 100); assert.match((await chef('sms', { k: 'inv:r0', dry: 1 })).j.text, /\/z\//);
  const g = await fetch(url), t = await g.text(); assert.match(t, /Kartla öde/); assert.equal((await fetch(U + '/z/' + 'a'.repeat(22))).status, 404);
  const k = await fetch(url, { method: 'POST', redirect: 'manual' }); assert.equal(k.status, 303); assert.match(k.headers.get('location'), /co-1$/);
  const k2 = await fetch(url, { method: 'POST', redirect: 'manual' }); assert.match(k2.headers.get('location'), /co-2$/); assert.equal(f.z.checkouts.get('co-1').status, 'EXPIRED', 'alte Zahlung geschlossen');
  assert.match(await (await fetch(url + '?r=1')).text(), /Onay bekleniyor/);
  const falsch = await fetch(U + '/api/hook/sumup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'co-2', status: 'PAID' }) }); assert.equal(falsch.status, 200); assert.equal((await state()).R.r0.d.st, 'offen', 'Meldung allein bucht nichts');
  f.z.checkouts.get('co-2').status = 'PAID'; f.z.checkouts.get('co-2').transaction_code = 'TC1'; assert.match(await (await fetch(url + '?r=1')).text(), /fatura ödendi/);
  const r = (await state()).R.r0.d; assert.equal(r.st, 'bezahlt'); assert.deepEqual(r.pay, { m: 'karte', d: heute, s: 100, ref: 'TC1', o: 1 }); assert.equal((await chef('pay/link', { rid: 'r0' })).j.error, 'nicht-offen');
  assert.equal((await op('R', 'r0', { ...r, st: 'offen' })).j.error, 'zahlung-fest');
});
test('Kasse anmelden: falsche PIN, dann bereit', async () => {
  assert.equal((await chef('conn/fiskaly', { key: 'fk', secret: 'fs' })).j.error, 'fon');
  assert.equal((await chef('conn/fiskaly', { pid: '12345678', uid: 'kassa1', pin: 'falsch' })).j.error, 'dienst-abgelehnt');
  f.z.pend = true; assert.equal((await chef('conn/fiskaly', { pid: '12345678', uid: 'kassa1', pin: '12345' })).j.st, 'wartet');
  for (const s of f.z.scu.values()) s.state = 'CREATED'; await until(async () => (await chef('conn')).j.fiskaly.st === 'bereit');
  assert.equal(f.z.scu.size, 1); assert.equal(f.z.reg.size, 1); assert.equal((await team('state')).j.me.co.kasse, true); assert.ok(!JSON.stringify((await chef('conn')).j).includes('12345"'));
});
test('Barzahlung bekommt signierten Beleg, Storno auch, Überweisung nicht', async () => {
  const r = re('r1', ''); await op('R', 'r1', r); const no = (await state()).R.r1.d.no; await op('R', 'r1', bez({ ...r, no }, 'bar'), team);
  const z = await until(async () => Object.values((await state()).Z || {}).find(z => z.d.rid === 'r1' && z.d.st === 'ok')?.d); assert.equal(z.s, 100); assert.equal(z.nr, '1'); assert.match(z.qr, /^_R1-AT/); assert.equal(z.test, true);
  const b = f.z.belege.get(z.id); assert.equal(b.pt, 'CASH'); assert.equal(b.text, `Zahlung zu Rechnung ${no}`);
  assert.equal((await op('Z', z.id, { ...z, s: 1 })).st, 403); assert.equal((await op('Z', z.id, null)).st, 403);
  await op('R', 'r1', { ...bez({ ...r, no }, 'bar'), st: 'storno' }); const s = await until(async () => Object.values((await state()).Z).find(z => z.d.art === 'storno' && z.d.st === 'ok')?.d); assert.equal(s.s, -100); assert.equal(f.z.belege.get(s.id).receipt_type, 'CANCELLATION');
  const n = f.z.belege.size; await op('R', 'r2', re('r2', '')); const r2 = (await state()).R.r2.d; await op('R', 'r2', bez(r2, 'ueb')); await new Promise(o => setTimeout(o, 400)); assert.equal(f.z.belege.size, n);
});
test('Terminal: senden, abbrechen, bezahlen, Beleg', async () => {
  await op('R', 'r3', re('r3', '', 59.9)); const a = (await team('pay/term', { rid: 'r3' })).j; assert.equal(f.z.terms.get('ct-1').value, 5990);
  assert.equal((await team('pay/term', { rid: 'r3' })).j.id, a.id, 'keine zweite Zahlung nebenher'); assert.equal((await team('pay/stop', { id: a.id })).j.st, 'aus');
  const b = (await team('pay/term', { rid: 'r3' })).j; f.z.terms.get('ct-2').status = 'SUCCESSFUL'; assert.equal((await team('pay/st', { id: b.id })).j.st, 'ok');
  const z = await until(async () => Object.values((await state()).Z).find(z => z.d.rid === 'r3' && z.d.st === 'ok')?.d); assert.equal(f.z.belege.get(z.id).pt, 'NON_CASH'); assert.equal((await state()).R.r3.d.pay.ref, 'TCTERM');
});
test('Doppelt bezahlt: Hinweis statt stiller Buchung', async () => {
  await op('R', 'r4', re('r4', '')); const { url } = (await chef('pay/link', { rid: 'r4' })).j, co = (await fetch(url, { method: 'POST', redirect: 'manual' })).headers.get('location').split('/').at(-1);
  await op('R', 'r4', bez((await state()).R.r4.d, 'ueb')); f.z.checkouts.get(co).status = 'PAID'; const r = await until(async () => { const r = (await state()).R.r4.d; return r.px && r; }); assert.equal(r.pay.m, 'ueb'); assert.equal(r.px[0].s, 100);
});
test('Ausfall der Kasse: Beleg wartet, dieselbe Kennung, auch nach Neustart', async () => {
  f.z.aus.fiskaly = 503; await op('R', 'r5', re('r5', '')); await op('R', 'r5', bez((await state()).R.r5.d, 'bar'));
  const z = await until(async () => Object.values((await state()).Z).find(z => z.d.rid === 'r5' && z.d.st === 'aus')?.d); await down(); f.z.aus.fiskaly = 0; await up();
  assert.equal((await chef('conn')).j.wart, 1); await chef('conn/nach', {}); const ok = (await state()).Z[z.id].d; assert.equal(ok.st, 'ok'); assert.ok(f.z.belege.has(z.id)); assert.equal((await chef('conn')).j.fiskaly.err, '');
  assert.ok((await chef('conn/dep')).j['Belege-Gruppe']); assert.ok(fs.existsSync(path.join(dir, 'files/1/kassa', `dep7-${heute.slice(0, 7)}.json`)));
});
test('Anderer Hauptschlüssel: Verbindung verlangt neue Eingabe, nichts stürzt ab', async () => {
  await down(); fs.rmSync(path.join(dir, 'schluessel')); await up(); const c = (await chef('conn')).j; assert.equal(c.seven.err, 'schluessel-neu'); assert.equal((await chef('state')).j.me.co.sms, false); assert.equal((await chef('sms', { k: 'inv:r2', text: 'x' })).j.error, 'schluessel-neu');
});
