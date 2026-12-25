// SMS, Kartenzahlung und Registrierkasse: Einstellungen, Auslöser, Warteschlangen.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, seal, unseal } from './db.mjs';
import { iso, day, holiday, total, fee, r2 } from './regeln.mjs';
import { smsText, handy, parts } from './sms.mjs';
import { Dienst, seven, sumup, fiskaly } from './dienste.mjs';
import { zahlseite } from './zahlseite.mjs';

const MIN = 6e4, plus = (d, n) => { const x = day(d); x.setDate(x.getDate() + n); return iso(x); };
const AUTO = ['apt', 'ord', 'pk'];

export function anbind({ db, q, tx, put, all, log, today, W, Err, DEV, PORT }) {
  const conn = (ws, svc) => { const r = q('SELECT cfg,sec,err FROM conn WHERE ws=? AND svc=?').get(ws, svc); return r ? { cfg: JSON.parse(r.cfg), sec: unseal(r.sec, ws + ':' + svc), err: r.err } : null; };
  const keep = (ws, svc, cfg, sec) => q("INSERT INTO conn(ws,svc,cfg,sec,err) VALUES(?,?,?,?,'') ON CONFLICT(ws,svc) DO UPDATE SET cfg=excluded.cfg,sec=excluded.sec,err=''").run(ws, svc, JSON.stringify(cfg), seal(sec, ws + ':' + svc));
  const setCfg = (ws, svc, cfg) => q('UPDATE conn SET cfg=? WHERE ws=? AND svc=?').run(JSON.stringify(cfg), ws, svc);
  const setErr = (ws, svc, e) => q('UPDATE conn SET err=? WHERE ws=? AND svc=? AND err<>?').run(e, ws, svc, e);
  const rec = (ws, c, i) => { const r = q('SELECT json FROM rec WHERE ws=? AND col=? AND id=?').get(ws, c, String(i ?? '')); return r?.json ? JSON.parse(r.json) : null; };
  const need = (ws, svc) => { const c = conn(ws, svc); if (!c || c.cfg.on === false) throw new Err(409, 'nicht-verbunden'); if (!c.sec) throw new Err(409, 'schluessel-neu'); return c; };
  const root = ws => { const { host } = q('SELECT host FROM ws WHERE id=?').get(ws); return DEV ? `http://${host}:${PORT()}` : 'https://' + host; };
  // Fehler eines Dienstes so weitergeben, dass das Panel ihn in Worte fassen kann
  const ext = async f => { try { return await f(); } catch (e) { if (e instanceof Dienst) throw new Err(502, 'dienst-' + e.code, { info: e.info }); throw e; } };

  /** Was das Panel über die Verbindungen wissen darf, ohne Schlüssel */
  const flags = ws => {
    const s = conn(ws, 'seven'), u = conn(ws, 'sumup'), k = conn(ws, 'fiskaly'), on = c => !!c?.sec && c.cfg.on !== false;
    return { sms: on(s), auto: on(s) ? s.cfg.auto : [], link: on(u), term: on(u) && !!u.cfg.reader, kasse: kasseOn(ws, k), test: !!k && k.cfg.env !== 'LIVE', err: [['seven', s], ['sumup', u], ['fiskaly', k]].filter(([, c]) => c && c.cfg.on !== false && (c.err || !c.sec)).map(([n, c]) => [n, c.sec ? c.err : 'schluessel-neu']) };
  };

  /* ---------- SMS ---------- */
  const sent = (ws, k) => all(ws, 'N').some(n => n.k === k);
  const ctx = (ws, k) => {
    const i = k.indexOf(':'), ty = k.slice(0, i), id = k.slice(i + 1), w = W(ws);
    const t = ty === 'apt' ? rec(ws, 'T', id) : null, j = ty === 'ord' ? rec(ws, 'O', id) : ty === 'rdy' ? rec(ws, 'J', id) : null, r = ['inv', 'pay'].includes(ty) ? rec(ws, 'R', id) : null;
    const vid = ty === 'pk' ? id : (t || j || r)?.vid, v = vid ? rec(ws, 'V', vid) : null, c = v ? rec(ws, 'K', v.kid) : null;
    if (!(t || j || r || v) || !c && !t) throw new Err(404, 'unbekannt');
    const x = { ty, id, w, t, j, r, v, k: c || { name: t.name, tel: t.tel, lg: t.lg }, url: r && conn(ws, 'sumup')?.sec && r.st === 'offen' ? linkOf(ws, r.id) : '' };
    const to = handy(x.k.tel, w.cc), text = smsText(x); if (!text) throw new Err(400, 'eingabe');
    return { x, to, text, vid };
  };
  async function sms(ws, key, { text, auto = 0, uid = null }) {
    const s = need(ws, 'seven'), c = ctx(ws, key), body = text || c.text;
    if (!c.to) throw new Err(422, 'kein-handy');
    if (c.x.ty === 'pk' && !c.x.k.ok) throw new Err(422, 'einwilligung');
    if (q("SELECT 1 FROM sms WHERE ws=? AND k=? AND st IN('sendet','ok','unklar') AND ts>?").get(ws, key, Date.now() - (auto ? 300 * 864e5 : MIN))) throw new Err(409, 'schon');
    const d0 = day(today()).getTime();
    if (q("SELECT count(*) n FROM sms WHERE ws=? AND ts>=? AND st<>'fehler'").get(ws, d0).n >= (s.cfg.max || 50)) { setErr(ws, 'seven', 'tageslimit'); throw new Err(429, 'tageslimit'); }
    const id = randomBytes(9).toString('base64url');
    q("INSERT INTO sms(id,ws,k,kid,tel,auto,st,ts) VALUES(?,?,?,?,?,?,'sendet',?)").run(id, ws, key, c.x.k.id || null, c.to, auto, Date.now());
    try {
      const r = await seven.send(s.sec.key, { to: c.to, text: body, from: s.cfg.from, id });
      tx(db, () => {
        q("UPDATE sms SET st='ok',price=?,parts=? WHERE id=?").run(r.price, r.parts, id);
        put(ws, 'N', id, { id, k: key, kid: c.x.k.id || '', d: today(), v: 'SMS', ...(auto ? { a: 1 } : {}) });
        if (c.x.ty === 'pk') { const v = rec(ws, 'V', c.vid); if (v) put(ws, 'V', c.vid, { ...v, rem: today() }); }
      });
      setErr(ws, 'seven', ''); log(ws, uid, 'sms', 'N', id); return { parts: r.parts };
    } catch (e) {
      // Bei Funkstille ist offen, ob die SMS hinausging. Dann lieber nicht noch einmal schicken.
      if (!(e instanceof Dienst)) throw e;
      q('UPDATE sms SET st=?,err=? WHERE id=?').run(e.code === 'netz' ? 'unklar' : 'fehler', e.code + (e.info ? ': ' + e.info : ''), id);
      if (['guthaben', 'schluessel', 'absender'].includes(e.code)) setErr(ws, 'seven', e.code);
      throw new Err(502, 'dienst-' + e.code, { info: e.info });
    }
  }
  /** Wer bekommt heute automatisch eine Nachricht? */
  const due = (ws, kinds) => {
    const d = today(), r = [], T = all(ws, 'T');
    if (kinds.includes('apt')) T.filter(t => t.st === 'ok' && t.date === plus(d, 1)).forEach(t => r.push('apt:' + t.id));
    if (kinds.includes('pk')) {
      const K = new Map(all(ws, 'K').map(k => [k.id, k])), m = d.slice(0, 7), n = plus(m + '-01', 31).slice(0, 7);
      all(ws, 'V').filter(v => (v.hu === m || v.hu === n) && !v.rem && K.get(v.kid)?.ok && !T.some(t => t.vid === v.id && t.st === 'ok' && t.date >= d && /57a|Pickerl/.test(t.svc))).forEach(v => r.push('pk:' + v.id));
    }
    const N = new Set(all(ws, 'N').map(n => n.k)); return r.filter(k => !N.has(k));
  };
  const pause = new Map();
  async function smsRun(ws, now = new Date()) {
    const s = conn(ws, 'seven'); if (!s?.sec || s.cfg.on === false || (pause.get(ws) || 0) > Date.now()) return;
    const h = now.getHours(), d = iso(now), keys = [];
    for (const x of q('SELECT k FROM smsq WHERE ws=? AND at<=?').all(ws, now.getTime())) {
      const o = rec(ws, 'O', x.k.slice(4)); if (!s.cfg.auto.includes('ord') || o?.st !== 'fertig' || sent(ws, x.k)) q('DELETE FROM smsq WHERE ws=? AND k=?').run(ws, x.k); else if (h >= 7 && h < 21) keys.push(x.k);
    }
    if (h >= 10 && h < 18) keys.push(...due(ws, s.cfg.auto.filter(a => a === 'apt' || a === 'pk' && now.getDay() && !holiday(d))));
    for (const k of keys) {
      // Schlug schon einmal fehl oder ist unklar: von Hand entscheiden
      if (q("SELECT 1 FROM sms WHERE ws=? AND k=? AND auto=1 AND NOT (st='fehler' AND (err LIKE 'guthaben%' OR err LIKE 'schluessel%' OR err LIKE 'absender%'))").get(ws, k)) { q('DELETE FROM smsq WHERE ws=? AND k=?').run(ws, k); continue; }
      try { await sms(ws, k, { auto: 1 }); q('DELETE FROM smsq WHERE ws=? AND k=?').run(ws, k); }
      catch (e) {
        if (!(e instanceof Err)) throw e; const c = e.body.error;
        if (['kein-handy', 'einwilligung', 'schon', 'unbekannt'].includes(c)) {
          q('DELETE FROM smsq WHERE ws=? AND k=?').run(ws, k);
          if (c === 'kein-handy') q("INSERT INTO sms(id,ws,k,tel,auto,st,err,ts) VALUES(?,?,?,'',1,'fehler','kein-handy',?)").run(randomUUID(), ws, k, Date.now());
        } else if (['tageslimit', 'dienst-guthaben', 'dienst-schluessel', 'dienst-absender', 'dienst-netz'].includes(c)) { pause.set(ws, Date.now() + 30 * MIN); return; }
      }
    }
  }

  /* ---------- Kartenzahlung ---------- */
  function linkOf(ws, rid) {
    let t = q('SELECT tok FROM link WHERE ws=? AND rid=?').get(ws, rid)?.tok;
    if (!t) { t = randomBytes(16).toString('base64url'); q('INSERT INTO link(tok,ws,rid) VALUES(?,?,?)').run(t, ws, rid); }
    return `${root(ws)}/z/${t}`;
  }
  const openR = (ws, rid) => { const r = rec(ws, 'R', rid); if (r?.typ !== 're') throw new Err(404, 'unbekannt'); if (r.st !== 'offen') throw new Err(409, 'nicht-offen'); const s = r2(total(r) + fee(r)); if (s < 1) throw new Err(422, 'betrag'); return { r, s }; };
  /** Bestätigte Zahlung auf die Rechnung buchen. Ist sie schon bezahlt oder storniert, bleibt ein Hinweis zum Prüfen. */
  const settle = (p, amt, ref) => tx(db, () => {
    if (q('SELECT st FROM pay WHERE id=?').get(p.id).st === 'ok') return;
    q("UPDATE pay SET st='ok' WHERE id=?").run(p.id);
    const r = rec(p.ws, 'R', p.rid), s = r2(+amt), online = p.art === 'link';
    if (!r) return;
    if (r.st === 'offen' && Math.abs(s - p.amt) < .005) { const neu = { ...r, st: 'bezahlt', pay: { m: 'karte', d: today(), s, ref: String(ref).slice(0, 60), ...(online ? { o: 1 } : {}) } }; put(p.ws, 'R', p.rid, neu); after(p.ws, 'R', r, neu); }
    else put(p.ws, 'R', p.rid, { ...r, px: [...(r.px || []), { d: today(), s, ref: String(ref).slice(0, 60) }] });
    log(p.ws, p.uid, 'karte', 'R', p.rid);
  });
  const setPay = (id, st) => q("UPDATE pay SET st=? WHERE id=? AND st='offen'").run(st, id);
  async function verify(p) {
    if (p.st !== 'offen') return p.st;
    const c = conn(p.ws, 'sumup'); if (!c?.sec) return p.st;
    if (p.art === 'link') {
      const x = await sumup.checkout(c.sec.key, p.ref);
      if (x.status === 'PAID') settle(p, x.amount, x.transaction_code || x.transactions?.find(t => t.status === 'SUCCESSFUL')?.transaction_code || p.ref);
      else if (x.status === 'FAILED' || x.status === 'EXPIRED') setPay(p.id, 'aus');
    } else {
      const x = await sumup.trans(c.sec.key, c.cfg.mc, p.ref);
      if (x?.status === 'SUCCESSFUL') settle(p, x.amount, x.transaction_code || p.ref);
      else if (x?.status === 'FAILED' || x?.status === 'CANCELLED') setPay(p.id, 'aus');
      else if (Date.now() - p.ts > 15 * MIN) setPay(p.id, 'aus');
    }
    return q('SELECT st FROM pay WHERE id=?').get(p.id).st;
  }
  const newPay = (ws, rid, art, amt, uid) => { const id = randomBytes(12).toString('base64url'); q("INSERT INTO pay(id,ws,rid,art,amt,st,uid,ts) VALUES(?,?,?,?,?,'neu',?,?)").run(id, ws, rid, art, amt, uid, Date.now()); return id; };
  const byId = (ws, id) => q('SELECT * FROM pay WHERE id=? AND ws=?').get(String(id), ws);
  const hook = ws => `${root(ws)}/api/hook/sumup`;

  /** Öffentliche Zahlseite /z/<token>. Der Checkout bei SumUp lebt nur 30 Minuten, darum entsteht er erst beim Klick. */
  const busy = new Map();
  const lock = (k, f) => { const p = (busy.get(k) || Promise.resolve()).then(f, f); busy.set(k, p.catch(() => { })); p.finally(() => busy.size > 500 && busy.clear()).catch(() => { }); return p; };
  async function zahl(req, res, tok, lim) {
    const x = /^[\w-]{22}$/.test(tok) && q('SELECT ws,rid FROM link WHERE tok=?').get(tok), r = x && rec(x.ws, 'R', x.rid);
    if (!r) throw new Err(404, 'unbekannt');
    const w = W(x.ws), v = r.vid && rec(x.ws, 'V', r.vid), k = v && rec(x.ws, 'K', v.kid), lg = ['tr', 'en'].includes(k?.lg) ? k.lg : 'de', c = conn(x.ws, 'sumup');
    const show = (st, code = 200) => zahlseite(res, { w, r, s: r2(total(r) + fee(r)), lg, st, code });
    const last = () => q("SELECT * FROM pay WHERE ws=? AND rid=? AND art='link' AND st='offen' ORDER BY ts DESC").all(x.ws, x.rid);
    if (r.st === 'bezahlt') return show('ok'); if (r.st !== 'offen' || !c?.sec || c.cfg.on === false) return show('zu');
    if (req.method === 'GET' || req.method === 'HEAD') {
      let st = 'neu';
      if (/[?&]r=1/.test(req.url)) { st = 'wart'; for (const p of last()) try { if (await verify(p) === 'ok') st = 'ok'; else if (byId(x.ws, p.id).st === 'aus') st = 'fehl'; } catch (e) { if (!(e instanceof Dienst)) throw e; } }
      return show(st);
    }
    if (req.method !== 'POST') throw new Err(405, 'methode');
    lim();
    return lock(tok, async () => {
      try {
        // Eine ältere offene Zahlung zuerst prüfen und schließen, damit niemand doppelt zahlt
        for (const p of last()) { if (await verify(p) === 'ok') return show('ok'); if (byId(x.ws, p.id).st !== 'offen') continue; try { await sumup.close(c.sec.key, p.ref); } catch (e) { if (e.code === 'netz') throw e; } if (await verify(p).catch(e => { if (e.st === 404) return 'aus'; throw e; }) === 'ok') return show('ok'); setPay(p.id, 'aus'); }
        const { s } = openR(x.ws, x.rid), id = newPay(x.ws, x.rid, 'link', s, null);
        const j = await sumup.link(c.sec.key, c.cfg.mc, { ref: id, amount: s, text: `Rechnung ${r.no}, ${w.name}`.slice(0, 200), back: `${root(x.ws)}/z/${tok}?r=1`, hook: hook(x.ws) });
        if (!/^https:\/\/([\w-]+\.)*sumup\.com\//.test(j?.hosted_checkout_url || '') && !DEV) throw new Dienst('abgelehnt', 'Keine Zahlseite erhalten');
        q("UPDATE pay SET ref=?,url=?,st='offen' WHERE id=?").run(j.id, j.hosted_checkout_url, id);
        res.writeHead(303, { Location: j.hosted_checkout_url, 'Cache-Control': 'no-store' }); res.end();
      } catch (e) {
        if (!(e instanceof Dienst)) throw e; console.error(new Date().toISOString(), 'SumUp', e.code, e.info); if (e.code !== 'netz') setErr(x.ws, 'sumup', e.code + ': ' + e.info); return show('fehl', 502);
      }
    });
  }

  /* ---------- Registrierkasse ----------
     Barzahlungen und Kartenzahlungen vor Ort bekommen einen signierten Beleg. Die Rechnung selbst enthält die USt schon,
     der Beleg verweist deshalb auf ihre Nummer und führt den Bruttobetrag mit 0 %. Zahlungen über den Link sind keine Barumsätze. */
  function kasseOn(ws, k = conn(ws, 'fiskaly')) { return !!k && k.cfg.on !== false && k.cfg.st === 'bereit' && W(ws).cc !== 'DE'; }
  const hatBeleg = (ws, rid) => all(ws, 'Z').filter(z => z.rid === rid);
  function beleg(ws, r, s, m, storno) {
    const id = randomUUID(), now = new Date(), t = `${storno ? 'Storno Zahlung' : 'Zahlung'} zu Rechnung ${r.no}`, a = s.toFixed(2);
    const z = { id, rid: r.id, art: storno ? 'storno' : 'normal', s, m, t, d: iso(now), h: now.toTimeString().slice(0, 5), st: 'neu' };
    const n = Number(q('SELECT coalesce(max(n),0)+1 n FROM rksv').get().n);
    q('INSERT INTO rksv(id,ws,n,body) VALUES(?,?,?,?)').run(id, ws, n, JSON.stringify({ receipt_type: storno ? 'CANCELLATION' : 'NORMAL', schema: { standard_v1: { amounts_per_vat_rate: [{ vat_rate: 'ZERO', amount: a }], amounts_per_payment_type: [{ payment_type: m === 'bar' ? 'CASH' : 'NON_CASH', amount: a, currency_code: 'EUR' }], line_items: [{ quantity: '1', text: t, price_per_unit: a }] } } }));
    put(ws, 'Z', id, z);
  }
  /** Läuft in derselben Transaktion wie die Änderung */
  function after(ws, c, old, neu) {
    if (c === 'O' && neu?.st === 'fertig' && old?.st !== 'fertig' && conn(ws, 'seven')?.cfg.auto?.includes('ord')) q('INSERT INTO smsq(ws,k,at) VALUES(?,?,?) ON CONFLICT(ws,k) DO UPDATE SET at=excluded.at').run(ws, 'ord:' + neu.id, Date.now() + (DEV ? 1000 : 2 * MIN));
    if (c !== 'R' || neu?.typ !== 're') return;
    const p = neu.pay, war = old?.st === 'bezahlt';
    if (neu.st === 'bezahlt' && !war && kasseOn(ws) && ['bar', 'karte'].includes(p?.m) && !p.o && +p.s) { beleg(ws, neu, r2(+p.s), p.m, false); wake(ws); }
    if (neu.st === 'storno' && war) { const z = hatBeleg(ws, neu.id), s = r2(z.reduce((a, x) => a + x.s, 0)); if (s) { beleg(ws, neu, -s, z[0].m, true); wake(ws); } }
  }
  /** Eine Zahlung mit Kassenbeleg oder Kartennachweis lässt sich nur stornieren, nicht umschreiben */
  const fest = (ws, c, old, neu) => c === 'R' && old?.st === 'bezahlt' && neu && (neu.st === 'offen' || JSON.stringify(old.pay) !== JSON.stringify(neu.pay)) && (old.pay?.ref || hatBeleg(ws, old.id).length) ? 'zahlung-fest' : '';

  const toks = new Map();
  const token = async (ws, k, neu) => { const t = toks.get(ws); if (!neu && t && t.exp > Date.now()) return t.t; const a = await fiskaly.auth(k.sec.key, k.sec.secret); toks.set(ws, a); return a.t; };
  const run = new Map();
  const wake = ws => setTimeout(() => sign(ws).catch(e => console.error('Kassa', e)), 50);
  function sign(ws) { if (run.has(ws)) { run.get(ws).more = true; return run.get(ws).p; } const o = { more: false }; run.set(ws, o); o.p = (async () => { try { do { o.more = false; await signAll(ws); } while (o.more); } finally { run.delete(ws); } })(); return o.p; }
  async function signAll(ws) {
    const k = conn(ws, 'fiskaly'); if (!k?.sec || k.cfg.st !== 'bereit') return;
    const upd = (id, x) => { const z = rec(ws, 'Z', id); if (z && Object.entries(x).some(([a, b]) => z[a] !== b)) put(ws, 'Z', id, { ...z, ...x }); };
    for (;;) {
      const j = q('SELECT id,body,tries,next FROM rksv WHERE ws=? AND next>=0 ORDER BY n LIMIT 1').get(ws); if (!j || j.next > Date.now()) return;
      try {
        let r; const go = async neu => fiskaly.sign(await token(ws, k, neu), k.cfg.reg, j.id, JSON.parse(j.body));
        try { r = await go(); } catch (e) { if (e.code !== 'schluessel') throw e; r = await go(true); }
        if (!r?.qr_code_data || !r.receipt_number) throw new Dienst('netz', 'Antwort unvollständig');
        tx(db, () => { q('DELETE FROM rksv WHERE id=?').run(j.id); upd(j.id, { st: 'ok', nr: r.receipt_number, at: r.time_signature, kid: r.cash_register_serial_number, qr: r.qr_code_data, sg: r.signed !== false, test: r._env !== 'LIVE', err: '' }); });
        setErr(ws, 'fiskaly', '');
      } catch (e) {
        if (!(e instanceof Dienst)) throw e;
        const hart = e.code === 'abgelehnt';
        tx(db, () => { q('UPDATE rksv SET tries=tries+1,next=? WHERE id=?').run(hart ? -1 : Date.now() + Math.min(30 * MIN, 30e3 * 2 ** j.tries), j.id); upd(j.id, { st: hart ? 'fehler' : 'aus', err: hart ? e.info : '' }); });
        setErr(ws, 'fiskaly', hart ? 'beleg' : e.code === 'schluessel' ? 'schluessel' : 'ausfall'); if (!hart) return;
      }
    }
  }
  /** Kasse schrittweise anmelden. Jeder Schritt darf wiederholt werden, die Kennungen stehen vorher fest. */
  async function setup(ws, k, fon) {
    const w = W(ws), uid = String(w.uid || '').replace(/[\s.-]/g, '').toUpperCase(); if (!/^ATU\d{8}$/.test(uid)) throw new Err(422, 'uid');
    const c = k.cfg, t = await token(ws, k, true), a = toks.get(ws);
    if (c.scu && (c.env !== a.env || c.org !== a.org)) { if (q('SELECT 1 FROM rksv WHERE ws=?').get(ws)) throw new Err(409, 'belege-offen'); delete c.scu; delete c.reg; c.st = 'neu'; }
    c.env = a.env; c.org = a.org; c.scu ||= randomUUID(); c.reg ||= randomUUID(); setCfg(ws, 'fiskaly', c);
    if (fon) await fiskaly.fon(t, fon.pid, fon.uid, fon.pin); else if (!await fiskaly.fonOk(t)) throw new Err(422, 'fon');
    let s = await fiskaly.scu(t, c.scu) || await fiskaly.scuNew(t, c.scu, uid, w.name);
    if (s.state === 'PENDING') { c.st = 'wartet'; setCfg(ws, 'fiskaly', c); return; }
    if (s.state === 'CREATED') s = await fiskaly.scuSet(t, c.scu, 'INITIALIZED');
    if (s.state !== 'INITIALIZED') throw new Err(502, 'dienst-abgelehnt', { info: 'Signatureinheit: ' + s.state });
    let r = await fiskaly.reg(t, c.reg) || await fiskaly.regNew(t, c.reg, `Werkpult, ${w.name}`.slice(0, 100));
    if (r.state === 'CREATED') r = await fiskaly.regSet(t, c.reg, 'REGISTERED');
    if (r.state === 'REGISTERED') r = await fiskaly.regSet(t, c.reg, 'INITIALIZED');
    if (r.state !== 'INITIALIZED') throw new Err(502, 'dienst-abgelehnt', { info: 'Kasse: ' + r.state });
    c.st = 'bereit'; c.kid = r.serial_number; c.on = true; setCfg(ws, 'fiskaly', c); setErr(ws, 'fiskaly', ''); wake(ws);
  }
  /** Datenerfassungsprotokoll einmal im Monat zu den Dateien legen, damit es in der Sicherung ist */
  async function depSave(ws) {
    const k = conn(ws, 'fiskaly'), m = today().slice(0, 7); if (!k?.sec || k.cfg.st !== 'bereit' || k.cfg.dep === m) return;
    const j = await fiskaly.dep(await token(ws, k), k.cfg.reg), dir = path.join(DATA, 'files', String(ws), 'kassa'), f = path.join(dir, `dep7-${m}.json`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.part', JSON.stringify(j), { mode: 0o600 }); fs.renameSync(f + '.part', f);
    const n = conn(ws, 'fiskaly'); n.cfg.dep = m; setCfg(ws, 'fiskaly', n.cfg);
  }

  /* ---------- Schnittstelle für das Panel ---------- */
  const S = (b, k, max = 300) => { const s = String(typeof b[k] === 'string' ? b[k] : '').trim(); if (s.length > max || /[\u0000-\u001f]/.test(s)) throw new Err(400, 'eingabe'); return s; };
  async function api(p, ws, u, get, json, chef) {
    if (p === 'conn' && get) {
      chef(); const s = conn(ws, 'seven'), m = conn(ws, 'sumup'), k = conn(ws, 'fiskaly'), v = c => c && { ...c.cfg, key: !!c.sec, err: c.sec ? c.err : 'schluessel-neu' };
      const o = { seven: v(s), sumup: v(m), fiskaly: v(k), due: { apt: due(ws, ['apt']).length, pk: due(ws, ['pk']).length }, log: q('SELECT k,kid,tel,auto,st,err,parts,ts FROM sms WHERE ws=? ORDER BY ts DESC LIMIT 15').all(ws), wart: q('SELECT count(*) n FROM rksv WHERE ws=?').get(ws).n };
      await Promise.all([s?.sec && seven.balance(s.sec.key).then(b => o.seven.geld = b, e => o.seven.err ||= e.code), m?.sec && sumup.readers(m.sec.key, m.cfg.mc).then(r => o.sumup.readers = r, e => o.sumup.err ||= e.code)]);
      return o;
    }
    if (p === 'conn/dep' && get) { chef(); const k = need(ws, 'fiskaly'); if (k.cfg.st !== 'bereit') throw new Err(409, 'nicht-verbunden'); log(ws, u.id, 'dep'); return ext(async () => fiskaly.dep(await token(ws, k), k.cfg.reg)); }
    if (get) return undefined;
    if (p === 'conn/seven') {
      chef(); const b = await json(), old = conn(ws, 'seven'), key = S(b, 'key') || old?.sec?.key; if (!key) throw new Err(400, 'schluessel');
      const from = S(b, 'from', 16).replace(/\s/g, ''); if (from && !/^([A-Za-z0-9]{1,11}|\+?\d{5,16})$/.test(from)) throw new Err(400, 'absender');
      await ext(() => seven.balance(key)); pause.delete(ws);
      keep(ws, 'seven', { on: true, from, auto: AUTO.filter(a => Array.isArray(b.auto) && b.auto.includes(a)), max: Math.min(500, Math.max(1, +b.max || 50)) }, { key }); log(ws, u.id, 'conn', null, 'seven'); return {};
    }
    if (p === 'conn/sumup') {
      chef(); const b = await json(), old = conn(ws, 'sumup'), key = S(b, 'key') || old?.sec?.key, mc = S(b, 'mc', 20).toUpperCase(); if (!key || !/^[A-Z0-9]{4,20}$/.test(mc)) throw new Err(400, 'schluessel');
      const rs = await ext(() => sumup.readers(key, mc)), rd = S(b, 'reader', 80); keep(ws, 'sumup', { on: true, mc, reader: rs.some(r => r.id === rd) ? rd : rs.length === 1 ? rs[0].id : '' }, { key }); log(ws, u.id, 'conn', null, 'sumup'); return {};
    }
    if (p === 'conn/reader') {
      chef(); const b = await json(), c = need(ws, 'sumup'), code = S(b, 'code', 12).toUpperCase().replace(/[\s-]/g, ''); if (!/^[A-Z0-9]{8,9}$/.test(code)) throw new Err(400, 'code');
      const r = await ext(() => sumup.pair(c.sec.key, c.cfg.mc, code, 'Werkpult')); setCfg(ws, 'sumup', { ...c.cfg, reader: r.id }); log(ws, u.id, 'reader'); return {};
    }
    if (p === 'conn/fiskaly') {
      chef(); const b = await json(), old = conn(ws, 'fiskaly'), key = S(b, 'key') || old?.sec?.key, secret = S(b, 'secret') || old?.sec?.secret; if (!key || !secret) throw new Err(400, 'schluessel');
      if (W(ws).cc === 'DE') throw new Err(422, 'nur-at');
      const pid = S(b, 'pid', 12), fon = pid ? { pid, uid: S(b, 'uid', 12), pin: S(b, 'pin', 128) } : null;
      return lock('kassa' + ws, async () => {
        const k = { cfg: { st: 'neu', ...old?.cfg }, sec: { key, secret } }; await ext(() => fiskaly.auth(key, secret));
        keep(ws, 'fiskaly', k.cfg, k.sec); log(ws, u.id, 'conn', null, 'fiskaly'); await ext(() => setup(ws, k, fon)); return { st: conn(ws, 'fiskaly').cfg.st };
      });
    }
    if (p === 'conn/off') {
      chef(); const svc = S(await json(), 'svc', 10), c = conn(ws, svc); if (!c) throw new Err(404, 'unbekannt'); log(ws, u.id, 'conn-off', null, svc);
      // Die Kasse bleibt mit ihrer Kennung gespeichert, sonst ginge der Zusammenhang der Belege verloren
      if (svc === 'fiskaly') { setCfg(ws, svc, { ...c.cfg, on: false }); return {}; }
      q('DELETE FROM conn WHERE ws=? AND svc=?').run(ws, svc); if (svc === 'seven') q('DELETE FROM smsq WHERE ws=?').run(ws); return {};
    }
    if (p === 'conn/nach') { chef(); await json(); q('UPDATE rksv SET next=0 WHERE ws=?').run(ws); await sign(ws); return { wart: q('SELECT count(*) n FROM rksv WHERE ws=?').get(ws).n }; }

    if (p === 'sms') {
      const b = await json(), k = S(b, 'k', 60); need(ws, 'seven');
      if (b.dry) { const c = ctx(ws, k); return { to: c.to, text: c.text, ...parts(c.text) }; }
      const text = String(b.text || '').trim(); if (!text || text.length > 1000) throw new Err(400, 'eingabe');
      return sms(ws, k, { text, uid: u.id });
    }
    if (p === 'pay/link') { const rid = S(await json(), 'rid', 40); need(ws, 'sumup'); const { s } = openR(ws, rid); return { url: linkOf(ws, rid), s }; }
    if (p === 'pay/term') {
      const rid = S(await json(), 'rid', 40), c = need(ws, 'sumup'); if (!c.cfg.reader) throw new Err(409, 'kein-geraet');
      return lock('term' + ws, async () => {
        // Eine noch laufende Zahlung derselben Rechnung zuerst klären, sonst zahlt der Kunde doppelt
        for (const p of q("SELECT * FROM pay WHERE ws=? AND rid=? AND art='term' AND st='offen'").all(ws, rid)) { await ext(() => verify(p)); if (byId(ws, p.id).st === 'offen') return { id: p.id, s: p.amt }; }
        const { r, s } = openR(ws, rid), id = newPay(ws, rid, 'term', s, u.id);
        const ref = await ext(() => sumup.start(c.sec.key, c.cfg.mc, c.cfg.reader, { amount: s, text: `Rechnung ${r.no}`, hook: hook(ws) })); if (!ref) throw new Err(502, 'dienst-abgelehnt', { info: '' });
        q("UPDATE pay SET ref=?,st='offen' WHERE id=?").run(ref, id); return { id, s };
      });
    }
    if (p === 'pay/st' || p === 'pay/stop') {
      const x = byId(ws, S(await json(), 'id', 40)); if (!x) throw new Err(404, 'unbekannt');
      if (p === 'pay/stop' && x.st === 'offen') { const c = need(ws, 'sumup'); await ext(() => sumup.stop(c.sec.key, c.cfg.mc, c.cfg.reader)); }
      try { return { st: await verify(x) }; } catch (e) { if (e instanceof Dienst) return { st: x.st, netz: 1 }; throw e; }
    }
    return undefined;
  }
  /** Meldung von SumUp. Der Inhalt zählt nicht als Beweis, er stößt nur die eigene Abfrage an. */
  async function melden(ws, b) {
    const id = String(b?.id || ''), c = String(b?.payload?.client_transaction_id || ''), p = q("SELECT * FROM pay WHERE ws=? AND st='offen' AND ref IN(?,?) AND ref<>''").get(ws, id, c);
    if (p) await verify(p).catch(e => { if (!(e instanceof Dienst)) throw e; });
  }

  let lauft = false;
  async function tick() {
    if (lauft) return; lauft = true;
    const safe = async (n, f) => { try { await f(); } catch (e) { if (!(e instanceof Dienst && e.code === 'netz')) console.error(new Date().toISOString(), n, e.message, e.info || ''); } };
    try {
      for (const p of q("SELECT * FROM pay WHERE st='offen' AND (ts>? OR art='term')").all(Date.now() - 50 * MIN)) await safe('SumUp', () => verify(p));
      q("UPDATE pay SET st='aus' WHERE st='offen' AND art='link' AND ts<?").run(Date.now() - 50 * MIN);
      for (const { ws, svc } of q('SELECT ws,svc FROM conn').all()) {
        if (svc === 'seven') await safe('SMS', () => smsRun(ws));
        if (svc === 'fiskaly') { const k = conn(ws, svc); if (k?.sec && k.cfg.st === 'wartet') await safe('Kassa', () => lock('kassa' + ws, () => setup(ws, k, null))); await safe('Kassa', () => sign(ws)); await safe('DEP', () => depSave(ws)); }
      }
    } finally { lauft = false; }
  }
  // Abgestürzt mitten im Senden: Ausgang unbekannt
  q("UPDATE sms SET st='unklar' WHERE st='sendet'").run(); q("UPDATE pay SET st='aus' WHERE st='neu'").run();
  const timer = setInterval(tick, DEV ? 2000 : 20000); timer.unref();
  return { api, after, fest, flags, zahl, melden, tick, smsRun };
}
