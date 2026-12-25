// Datenbank, Kennwörter, Sicherung. Keine Pakete nötig, nur Node ab 22.13.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startW } from './start.mjs';

export const DATA = path.resolve(process.env.WERKPULT_DATA || 'data');
export const BACKUP = path.resolve(process.env.WERKPULT_BACKUP || path.join(DATA, 'backup'));
const KEEP = Math.max(1, +(process.env.WERKPULT_BACKUP_DAYS || 30));
const DB = path.join(DATA, 'werkpult.db');
export const filePath = (ws, id) => path.join(DATA, 'files', String(ws), id);

export function openDb() {
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(DB);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS ws(id INTEGER PRIMARY KEY, host TEXT NOT NULL UNIQUE, seq INTEGER NOT NULL DEFAULT 0, ep TEXT NOT NULL, created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL REFERENCES ws(id), login TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('chef','team')),
      pw TEXT NOT NULL, tmp INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, UNIQUE(ws,login));
    CREATE TABLE IF NOT EXISTS sess(h TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users(id), exp INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rec(ws INTEGER NOT NULL REFERENCES ws(id), col TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, cr INTEGER NOT NULL, json TEXT, PRIMARY KEY(ws,col,id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS rec_rev ON rec(ws,rev);
    CREATE TABLE IF NOT EXISTS file(ws INTEGER NOT NULL REFERENCES ws(id), id TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, uid INTEGER NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(ws,id));
    CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, ts TEXT NOT NULL, uid INTEGER, op TEXT NOT NULL, col TEXT, rid TEXT);
    CREATE TABLE IF NOT EXISTS conn(ws INTEGER NOT NULL REFERENCES ws(id), svc TEXT NOT NULL, cfg TEXT NOT NULL, sec TEXT NOT NULL, err TEXT NOT NULL DEFAULT '', PRIMARY KEY(ws,svc));
    CREATE TABLE IF NOT EXISTS sms(id TEXT PRIMARY KEY, ws INTEGER NOT NULL, k TEXT NOT NULL, kid TEXT, tel TEXT NOT NULL, auto INTEGER NOT NULL, st TEXT NOT NULL, err TEXT NOT NULL DEFAULT '', price REAL, parts INTEGER, ts INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sms_k ON sms(ws,k);
    CREATE TABLE IF NOT EXISTS smsq(ws INTEGER NOT NULL, k TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(ws,k));
    CREATE TABLE IF NOT EXISTS link(tok TEXT PRIMARY KEY, ws INTEGER NOT NULL, rid TEXT NOT NULL, UNIQUE(ws,rid));
    CREATE TABLE IF NOT EXISTS pay(id TEXT PRIMARY KEY, ws INTEGER NOT NULL, rid TEXT NOT NULL, art TEXT NOT NULL, amt REAL NOT NULL, st TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', uid INTEGER, ts INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS pay_r ON pay(ws,rid);
    CREATE TABLE IF NOT EXISTS rksv(id TEXT PRIMARY KEY, ws INTEGER NOT NULL, n INTEGER NOT NULL, body TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0);`);
  return db;
}
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const kdf = (pw, salt) => new Promise((ok, no) => scrypt(pw.normalize('NFKC'), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 << 20 }, (e, k) => e ? no(e) : ok(k)));
export async function hashPw(pw) { const s = randomBytes(16); return `s1$${s.toString('base64')}$${(await kdf(pw, s)).toString('base64')}`; }
export async function checkPw(pw, h) { const [, s, k] = h.split('$'), b = Buffer.from(k, 'base64'); return timingSafeEqual(await kdf(pw, Buffer.from(s, 'base64')), b); }
export const newPw = () => { const A = 'abcdefghjkmnpqrstuvwxyz23456789', o = []; while (o.length < 12) { const b = randomBytes(1)[0]; if (b < 248) o.push(A[b % 31]); } return o.join('').replace(/(.{4})(?=.)/g, '$1-'); };
/* Zugangsschlüssel fremder Dienste liegen nur verschlüsselt in der Datenbank und damit auch in der Sicherung.
   Der Hauptschlüssel kommt aus WERKPULT_KEY oder aus einer eigenen Datei, die nicht mitgesichert wird. */
let master;
const mk = () => master ||= (() => {
  if (process.env.WERKPULT_KEY) { if (process.env.WERKPULT_KEY.length < 32) throw new Error('WERKPULT_KEY braucht mindestens 32 Zeichen'); return createHash('sha256').update(process.env.WERKPULT_KEY).digest(); }
  const f = path.join(DATA, 'schluessel');
  if (!fs.existsSync(f)) fs.writeFileSync(f, randomBytes(32).toString('base64'), { mode: 0o600 });
  const k = Buffer.from(fs.readFileSync(f, 'utf8'), 'base64'); if (k.length !== 32) throw new Error('Die Schlüsseldatei ist beschädigt: ' + f); return k;
})();
export function seal(o, aad) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', mk(), iv); c.setAAD(Buffer.from(aad)); const b = Buffer.concat([c.update(JSON.stringify(o)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64'); }
/** null, wenn der Hauptschlüssel nicht passt, zum Beispiel nach einer Rücksicherung auf einem neuen Rechner */
export function unseal(s, aad) { try { const b = Buffer.from(s, 'base64'), d = createDecipheriv('aes-256-gcm', mk(), b.subarray(0, 12)); d.setAAD(Buffer.from(aad)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()])); } catch { return null; } }
export const sha = b => createHash('sha256').update(b).digest('hex');

export async function addWorkshop(db, { host, name, mail, login, person }) {
  const pw = newPw(), h = await hashPw(pw), now = new Date().toISOString();
  tx(db, () => {
    const ws = Number(db.prepare('INSERT INTO ws(host,seq,ep,created) VALUES(?,1,?,?)').run(host.toLowerCase(), newPw(), now).lastInsertRowid);
    db.prepare("INSERT INTO rec(ws,col,id,rev,cr,json) VALUES(?,'W','W',1,1,?)").run(ws, JSON.stringify(startW(name, mail)));
    const e = db.prepare("INSERT INTO rec(ws,col,id,rev,cr,json) VALUES(?,'E',?,1,1,?)");
    for (const x of [{ id: 'm1', typ: 'm', n: person || 'Meister' }, { id: 'l1', typ: 'l', n: 'Hebebühne 1' }]) e.run(ws, x.id, JSON.stringify(x));
    db.prepare("INSERT INTO users(ws,login,name,role,pw,created) VALUES(?,?,?,'chef',?,?)").run(ws, login.toLowerCase(), person || login, h, now);
  });
  return pw;
}

/* ---------- Sicherung ----------
   Ein Ordner je Tag: Datenbank (in sich stimmige Kopie) und alle Dateien.
   Unveränderte Dateien werden mit der vorigen Sicherung verknüpft und belegen den Platz nur einmal. */
const isDay = n => /^\d{4}-\d\d-\d\d$/.test(n);
export const backups = () => { try { return fs.readdirSync(BACKUP).filter(isDay).sort(); } catch { return []; } };
const walk = d => { try { return fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(d, path.join(e.parentPath, e.name))); } catch { return []; } };

export function backup(db, dayName) {
  fs.mkdirSync(BACKUP, { recursive: true, mode: 0o700 });
  const tmp = path.join(BACKUP, dayName + '.tmp'), dst = path.join(BACKUP, dayName), prev = backups().filter(x => x !== dayName).at(-1);
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { mode: 0o700 });
  db.prepare('VACUUM INTO ?').run(path.join(tmp, 'werkpult.db'));
  const files = walk(path.join(DATA, 'files')).filter(f => !f.endsWith('.part'));
  for (const f of files) {
    const to = path.join(tmp, 'files', f); fs.mkdirSync(path.dirname(to), { recursive: true });
    const old = prev && path.join(BACKUP, prev, 'files', f);
    try { if (!old) throw 0; fs.linkSync(old, to); } catch { fs.copyFileSync(path.join(DATA, 'files', f), to); }
  }
  const info = verify(tmp);
  fs.writeFileSync(path.join(tmp, 'info.json'), JSON.stringify({ created: new Date().toISOString(), ...info }));
  fs.rmSync(dst, { recursive: true, force: true }); fs.renameSync(tmp, dst);
  for (const d of backups().slice(0, -KEEP)) fs.rmSync(path.join(BACKUP, d), { recursive: true, force: true });
  return info;
}
/** Öffnet die Kopie, prüft sie und vergleicht die Dateiliste mit der Datenbank. */
export function verify(dir) {
  const c = new DatabaseSync(path.join(dir, 'werkpult.db'));
  try {
    const r = c.prepare('PRAGMA integrity_check').get().integrity_check;
    if (r !== 'ok') throw new Error('Sicherung beschädigt: ' + r);
    c.exec('DELETE FROM sess');
    const missing = c.prepare('SELECT ws,id,size FROM file').all().filter(f => { try { return fs.statSync(path.join(dir, 'files', String(f.ws), f.id)).size !== f.size; } catch { return true; } });
    if (missing.length) throw new Error(`Sicherung unvollständig: ${missing.length} Dateien fehlen`);
    return { records: c.prepare('SELECT count(*) n FROM rec WHERE json IS NOT NULL').get().n, files: c.prepare('SELECT count(*) n FROM file').get().n };
  } finally { c.close(); }
}
/** Spielt eine Sicherung ein. Der bisherige Stand bleibt als Ordner daneben liegen. */
export function restore(dayName) {
  const src = path.join(BACKUP, dayName);
  if (!isDay(dayName) || !fs.existsSync(src)) throw new Error('Diese Sicherung gibt es nicht: ' + dayName);
  const info = verify(src);
  if (fs.existsSync(DB)) {
    const c = new DatabaseSync(DB);
    try { c.exec('PRAGMA journal_mode=DELETE'); } catch (e) { if (/locked|busy/i.test(e.message)) throw new Error('Der Server läuft noch. Bitte zuerst stoppen.'); /* beschädigt: genau dafür gibt es die Rücksicherung */ } finally { c.close(); }
  }
  const old = path.join(DATA, 'vor-restore-' + new Date().toISOString().replace(/[:.]/g, '-')); fs.mkdirSync(old, { mode: 0o700 });
  for (const n of ['werkpult.db', 'werkpult.db-wal', 'werkpult.db-shm', 'files']) if (fs.existsSync(path.join(DATA, n))) fs.renameSync(path.join(DATA, n), path.join(old, n));
  fs.copyFileSync(path.join(src, 'werkpult.db'), DB);
  // Neue Kennung: offene Browser laden danach alles frisch
  const n = new DatabaseSync(DB); n.prepare('UPDATE ws SET ep=?').run(newPw()); n.close();
  if (fs.existsSync(path.join(src, 'files'))) fs.cpSync(path.join(src, 'files'), path.join(DATA, 'files'), { recursive: true });
  return { ...info, old };
}
