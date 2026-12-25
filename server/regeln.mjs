// Regeln, die der Server unabhängig vom Browser durchsetzt.
export const COLS = ['W', 'K', 'V', 'J', 'R', 'T', 'L', 'A', 'C', 'P', 'S', 'M', 'B', 'N', 'O', 'E', 'F', 'X', 'Z'];
const CHEF_READ = new Set(['B']);
const CHEF_WRITE = new Set(['W', 'B', 'E', 'C', 'L']);
const CHEF_DELETE = new Set(['K', 'V', 'J', 'S']);

export const mayRead = (role, c) => role === 'chef' || !CHEF_READ.has(c);
// Z = Kassenbelege, schreibt nur der Server
export const mayWrite = (role, c, del) => c !== 'Z' && (role === 'chef' || !(CHEF_WRITE.has(c) || (del && CHEF_DELETE.has(c))));

const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const FROZEN = ['typ', 'no', 'date', 'sd', 'it', 'dr', 'vr', 'note', 'jid', 'vid'];

/** Prüft eine Änderung gegen den gespeicherten Stand. Gibt einen Fehlercode zurück oder ''. */
export function check(c, old, neu) {
  if (c === 'W' && !(typeof neu.name === 'string' && Array.isArray(neu.svc) && Array.isArray(neu.off) && neu.open?.length === 7)) return 'form';
  if (c === 'T' && neu && !(/^\d{4}-\d\d-\d\d$/.test(neu.date) && /^\d\d:\d\d$/.test(neu.time))) return 'form';
  if (c === 'R' && old?.typ === 're') {
    if (!neu) return 'rechnung-loeschen';
    if (FROZEN.some(k => !eq(old[k], neu[k]))) return 'rechnung-fest';
    if (old.kx?.name && (old.kx.name !== neu.kx?.name || (old.kx.adr && !eq(old.kx, neu.kx)))) return 'rechnung-fest';
    if (old.st === 'storno' && neu.st !== 'storno') return 'rechnung-storno';
  }
  if (c === 'R' && old && old.typ !== neu?.typ && neu) return 'rechnung-fest';
  if (c === 'X' && old) {
    if (!neu) return 'kassa-fest';
    if (Object.keys({ ...old, ...neu }).some(k => k !== 'sto' && !eq(old[k], neu[k]))) return 'kassa-fest';
  }
  if (c === 'O' && neu && old && old.no !== neu.no) return 'nummer-fest';
  return '';
}

/* Fortlaufende Nummern vergibt der Server. rows = vorhandene Datensätze derselben Sammlung. */
export function nextNo(c, d, rows, w) {
  const last = x => +String(x.no).split('-').at(-1) || 0, max = a => Math.max(0, ...a.map(last)) + 1;
  if (c === 'O') return 'AU-' + max(rows);
  if (c === 'X') return 'K-' + max(rows);
  if (c === 'R' && d.typ === 'kva') return 'AN-' + max(rows.filter(r => r.typ === 'kva'));
  if (c === 'R' && d.typ === 're') {
    const y = String(d.date).slice(0, 4), start = +(w.n0?.[y]) || 0;
    return y + '-' + Math.max(start + 1, max(rows.filter(r => r.typ === 're' && String(r.no).startsWith(y + '-'))));
  }
  return '';
}

/* Rechnungsbetrag, gerundet wie im Panel */
export const r2 = n => Math.round(n * 100) / 100;
export const total = r => r2(r2(r.it.reduce((s, x) => s + r2((+x.p || 0) * (x.q ?? 1)), 0)) * (1 - (+r.dr || 0) / 100));
export const fee = r => +(r.mn || []).at(-1)?.fee || 0;

/* ---------- Freie Zeiten, gleich gerechnet wie auf der Webseite ---------- */
const p2 = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const day = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const min = t => { const [a, b] = t.split(':'); return a * 60 + +b; };
const hhmm = n => p2(n / 60 | 0) + ':' + p2(n % 60);

export function holiday(d) {
  const y = +d.slice(0, 4), md = d.slice(5);
  if (['01-01', '01-06', '05-01', '08-15', '10-26', '11-01', '12-08', '12-25', '12-26'].includes(md)) return true;
  const a = y % 19, b = y / 100 | 0, c = y % 100, h = (19 * a + b - (b / 4 | 0) - ((b - ((b + 8) / 25 | 0) + 1) / 3 | 0) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * (c / 4 | 0) - h - c % 4) % 7, q = (a + 11 * h + 22 * l) / 451 | 0, x = h + l - 7 * q + 114;
  const m = x / 31 | 0, t = x % 31 + 1;
  return [1, 39, 50, 60].some(n => iso(new Date(y, m - 1, t + n)) === d);
}

export function slots(d, w, T, now = new Date()) {
  const today = iso(now);
  if (!/^\d{4}-\d\d-\d\d$/.test(d) || iso(day(d)) !== d || d < today || day(d) - now > 370 * 864e5) return [];
  const o = w.open[day(d).getDay()];
  if (o.s !== 'offen' || holiday(d) || w.off.some(x => x.a && d >= x.a && d <= (x.b || x.a))) return [];
  const from = d === today ? now.getHours() * 60 + now.getMinutes() : -1, r = [];
  const busy = t => T.filter(x => x.st !== 'nein' && x.date === d && min(x.time) < t + 60 && t < min(x.time) + (+x.dur || 60)).length;
  for (let m = min(o.f); m + 60 <= min(o.b); m += 60) if (m > from && busy(m) < (w.cap || 1)) r.push(hhmm(m));
  return r;
}

/* Aktionspreis für eine Buchung, damit der Preis nicht aus dem Browser des Kunden kommt */
export function offer(s, C, today) {
  const cut = (c, p) => Math.max(0, Math.round((c.typ === 'pct' ? p * (1 - c.v / 100) : p - c.v) * 100) / 100);
  const c = s?.p ? C.filter(c => c.on && c.a <= today && today <= c.b && (!c.svc || c.svc === s.id)).sort((a, b) => cut(a, s.p) - cut(b, s.p))[0] : null;
  return c ? { disc: c.typ === 'pct' ? `−${String(c.v).replace('.', ',')} %` : `−€ ${String(c.v).replace('.', ',')}`, dp: cut(c, s.p) } : {};
}

/* Was Besucher der Webseite sehen dürfen */
const W_PUB = ['name', 'h', 'p', 'ban', 'banOn', 'lstOn', 'huOn', 'col', 'tel', 'mail', 'adr', 'uid', 'own', 'fn', 'logo', 'nameOn', 'about', 'open', 'off', 'hrs', 'svc', 'cap', 'cc', 'tr', 'en', 'imp', 'dse', 'lk'];
export const publicSite = (w, L, C, T, today) => ({
  W: Object.fromEntries(W_PUB.filter(k => w[k] !== undefined).map(k => [k, k === 'svc' ? w.svc.filter(s => s.on) : w[k]])),
  L: L.filter(x => x.st === 'aktiv' || x.st === 'reserviert'),
  C: C.filter(c => c.on && c.a <= today && c.b >= today),
  T: T.filter(t => t.date >= today && t.st !== 'nein').map((t, i) => ({ id: 'b' + i, date: t.date, time: t.time, dur: t.dur || 60, st: 'ok' })),
});
export { iso, day };
