// Verbindungen nach außen: seven.io (SMS), SumUp (Karte), fiskaly SIGN AT (Registrierkasse). Nur Aufrufe, keine Datenbank.
const FAKE = process.env.WERKPULT_DEV === '1' ? process.env.WERKPULT_FAKE || '' : '';
const BASE = { seven: 'https://gateway.seven.io/api', sumup: 'https://api.sumup.com', fiskaly: 'https://rksv.fiskaly.com/api/v1' };
const base = n => FAKE ? `${FAKE}/${n}` : BASE[n];

/** code: 'netz' = Ausgang unbekannt oder Dienst gestört, 'schluessel' = Zugang falsch, 'abgelehnt' = Dienst sagt nein */
export class Dienst extends Error { constructor(code, info = '', st = 0) { super(code); this.code = code; this.info = String(info).slice(0, 300); this.st = st; } }

async function call(n, method, p, { headers = {}, json, form, ms = 15000 } = {}) {
  let r, t;
  try {
    r = await fetch(base(n) + p, { method, redirect: 'error', signal: AbortSignal.timeout(ms), headers: { Accept: 'application/json', ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined });
    t = await r.text();
  } catch (e) { throw new Dienst('netz', e.cause?.code || e.name); }
  let j = null; try { j = JSON.parse(t); } catch { }
  if (r.ok) return j;
  const x = Array.isArray(j) ? j[0] : j, info = x?.message || x?.detail || x?.title || x?.error_message || x?.errors?.detail || x?.error || `HTTP ${r.status}`;
  throw new Dienst(r.status === 401 ? 'schluessel' : r.status >= 500 || r.status === 429 || r.status === 408 ? 'netz' : 'abgelehnt', typeof info === 'string' ? info : JSON.stringify(info), r.status);
}

/* ---------- seven.io ---------- */
const SMS_ERR = { 201: 'absender', 202: 'nummer', 305: 'text', 401: 'text', 402: 'schon', 500: 'guthaben', 501: 'guthaben', 900: 'schluessel', 901: 'schluessel', 902: 'schluessel', 903: 'schluessel' };
export const seven = {
  async balance(key) { const j = await call('seven', 'GET', '/balance', { headers: { 'X-Api-Key': key } }); const n = typeof j === 'number' ? j : +(j?.amount ?? NaN); if (!Number.isFinite(n) || j === 900) throw new Dienst('schluessel'); return { n, c: j.currency || 'EUR' }; },
  async send(key, { to, text, from, id }) {
    const j = await call('seven', 'POST', '/sms', { headers: { 'X-Api-Key': key }, form: { to, text, foreign_id: id, ...(from ? { from } : {}) } });
    const c = String(j?.success ?? j), m = j?.messages?.[0];
    if (c !== '100' || m && !m.success) { const e = m && !m.success && c === '100' ? String(m.error) : c; throw new Dienst(SMS_ERR[e] || 'abgelehnt', m?.error_text || 'Code ' + e); }
    return { id: String(m?.id || ''), price: +(m?.price ?? j.total_price) || 0, parts: +m?.parts || 1 };
  },
};

/* ---------- SumUp ---------- */
const su = (k, m, p, json) => call('sumup', m, p, { headers: { Authorization: 'Bearer ' + k }, json });
const e = encodeURIComponent;
export const sumup = {
  readers: async (k, mc) => ((await su(k, 'GET', `/v0.1/merchants/${e(mc)}/readers`))?.items || []).filter(r => r.status !== 'expired').map(r => ({ id: r.id, n: r.name, st: r.status })),
  pair: (k, mc, code, name) => su(k, 'POST', `/v0.1/merchants/${e(mc)}/readers`, { pairing_code: code, name }),
  link: (k, mc, { ref, amount, text, back, hook }) => su(k, 'POST', '/v0.1/checkouts', { checkout_reference: ref, amount, currency: 'EUR', merchant_code: mc, description: text, redirect_url: back, return_url: hook, hosted_checkout: { enabled: true } }),
  checkout: (k, id) => su(k, 'GET', `/v0.1/checkouts/${e(id)}`),
  close: (k, id) => su(k, 'DELETE', `/v0.1/checkouts/${e(id)}`),
  start: async (k, mc, r, { amount, text, hook }) => (await su(k, 'POST', `/v0.1/merchants/${e(mc)}/readers/${e(r)}/checkout`, { total_amount: { currency: 'EUR', value: Math.round(amount * 100) }, description: text, ...(hook.startsWith('https:') ? { return_url: hook } : {}) }))?.data?.client_transaction_id,
  stop: (k, mc, r) => su(k, 'POST', `/v0.1/merchants/${e(mc)}/readers/${e(r)}/terminate`),
  async trans(k, mc, id) { try { return await su(k, 'GET', `/v2.1/merchants/${e(mc)}/transactions?client_transaction_id=${e(id)}`); } catch (x) { if (x.st === 404) return null; throw x; } },
};

/* ---------- fiskaly SIGN AT ---------- */
const fi = (t, m, p, json, ms) => call('fiskaly', m, p, { headers: t ? { Authorization: 'Bearer ' + t } : {}, json, ms });
const look = async f => { try { return await f(); } catch (x) { if (x.st === 404) return null; throw x; } };
export const fiskaly = {
  async auth(key, secret) { const j = await fi('', 'POST', '/auth', { api_key: key, api_secret: secret }); if (!j?.access_token) throw new Dienst('schluessel'); return { t: j.access_token, exp: Date.now() + Math.max(60, (j.access_token_expires_in || 3600) - 120) * 1000, env: j.access_token_claims?.env || '', org: j.access_token_claims?.organization_id || '' }; },
  fon: (t, pid, uid, pin) => fi(t, 'PUT', '/fon/auth', { fon_participant_id: pid, fon_user_id: uid, fon_user_pin: pin }, 40000),
  fonOk: async t => (await look(() => fi(t, 'GET', '/fon/auth')))?.authentication_status === 'AUTHENTICATED',
  scu: (t, id) => look(() => fi(t, 'GET', `/signature-creation-unit/${id}`)),
  scuNew: (t, id, vat, name) => fi(t, 'PUT', `/signature-creation-unit/${id}`, { legal_entity_id: { vat_id: vat }, legal_entity_name: name }, 40000),
  scuSet: (t, id, state) => fi(t, 'PATCH', `/signature-creation-unit/${id}`, { state }, 40000),
  reg: (t, id) => look(() => fi(t, 'GET', `/cash-register/${id}`)),
  regNew: (t, id, d) => fi(t, 'PUT', `/cash-register/${id}`, { description: d }, 40000),
  regSet: (t, id, state) => fi(t, 'PATCH', `/cash-register/${id}`, { state }, 40000),
  sign: (t, reg, id, body) => fi(t, 'PUT', `/cash-register/${reg}/receipt/${id}`, body, 20000),
  dep: (t, reg) => fi(t, 'GET', `/cash-register/${reg}/export`, undefined, 120000),
};
