// Attrappen von seven.io, SumUp und fiskaly für die Tests. Form der Antworten laut deren Dokumentation.
import http from 'node:http';

export function attrappe(port) {
  const z = { sms: [], checkouts: new Map(), terms: new Map(), scu: new Map(), reg: new Map(), belege: new Map(), fon: false, aus: {}, nr: 0, log: [] };
  const srv = http.createServer(async (q, r) => {
    const a = []; for await (const b of q) a.push(b); const raw = Buffer.concat(a).toString(), u = new URL(q.url, 'http://x'), [, dienst, ...rest] = u.pathname.split('/'), p = '/' + rest.join('/');
    const out = (st, j) => { r.writeHead(st, { 'Content-Type': 'application/json' }); r.end(j === undefined ? '' : JSON.stringify(j)); };
    z.log.push(`${q.method} ${dienst}${p}`);
    if (z.aus[dienst]) return z.aus[dienst] === 'weg' ? q.socket.destroy() : out(z.aus[dienst], { message: 'Störung', code: 'E_TEST' });
    const auth = q.headers.authorization || '';
    if (dienst === 'seven') {
      if (q.headers['x-api-key'] !== 'sms-key') return out(401, 900);
      if (p === '/balance') return out(200, { amount: 12.5, currency: 'EUR' });
      const f = Object.fromEntries(new URLSearchParams(raw)); if (z.smsCode) return out(200, { success: z.smsCode, messages: [] });
      z.sms.push(f); return out(200, { success: '100', total_price: 0.075, messages: [{ id: '7' + z.sms.length, success: true, error: null, price: 0.075, parts: 1 }] });
    }
    const j = raw ? JSON.parse(raw) : {};
    if (dienst === 'sumup') {
      if (auth !== 'Bearer su-key') return out(401, { title: 'Unauthorized' });
      if (p === '/v0.1/merchants/MCTEST/readers' && q.method === 'GET') return out(200, { items: [{ id: 'rdr_1', name: 'Solo', status: 'paired', device: {} }] });
      if (p === '/v0.1/merchants/MCTEST/readers') return out(201, { id: 'rdr_2', name: j.name, status: 'processing' });
      if (p === '/v0.1/checkouts') { if (!j.hosted_checkout?.enabled || !(j.amount > 0)) return out(400, { message: 'Validation error' }); const c = { id: 'co-' + (z.checkouts.size + 1), ...j, status: 'PENDING', hosted_checkout_url: `http://127.0.0.1:${port}/zahlen/co-${z.checkouts.size + 1}` }; z.checkouts.set(c.id, c); return out(201, c); }
      if (p.startsWith('/v0.1/checkouts/')) { const c = z.checkouts.get(p.split('/').at(-1)); if (!c) return out(404, { message: 'Not found' }); if (q.method === 'DELETE') { if (c.status === 'PAID') return out(409, { message: 'paid' }); c.status = 'EXPIRED'; } return out(200, c); }
      if (p === '/v0.1/merchants/MCTEST/readers/rdr_1/checkout') { const id = 'ct-' + (z.terms.size + 1); z.terms.set(id, { ...j.total_amount, status: 'PENDING' }); return out(201, { data: { client_transaction_id: id } }); }
      if (p.endsWith('/terminate')) { for (const t of z.terms.values()) if (t.status === 'PENDING') t.status = 'CANCELLED'; return out(202); }
      if (p === '/v2.1/merchants/MCTEST/transactions') { const t = z.terms.get(u.searchParams.get('client_transaction_id')); return t && t.status !== 'PENDING' ? out(200, { amount: t.value / 100, currency: 'EUR', status: t.status, transaction_code: 'TCTERM' }) : out(404, { message: 'Not found' }); }
      return out(404, { message: 'Unbekannt: ' + p });
    }
    if (dienst === 'fiskaly') {
      if (p === '/auth') return j.api_key === 'fk' && j.api_secret === 'fs' ? out(200, { access_token: 'tok', access_token_expires_in: 86400, access_token_claims: { env: 'TEST', organization_id: 'org1' } }) : out(401, { message: 'Invalid credentials' });
      if (auth !== 'Bearer tok') return out(401, { message: 'token' });
      if (p === '/fon/auth') { if (q.method === 'PUT') { if (j.fon_user_pin !== '12345') return out(400, { message: 'FON abgelehnt' }); z.fon = true; } return out(200, { authentication_status: z.fon ? 'AUTHENTICATED' : 'UNAUTHENTICATED' }); }
      const [, art, id, sub, bid] = p.split('/'), m = art === 'cash-register' ? z.reg : z.scu, uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
      if (!uuid.test(id)) return out(400, { message: 'uuid' });
      if (sub === 'export') return out(200, { 'Belege-Gruppe': [{ 'Belege-kompakt': [...z.belege.keys()] }] });
      if (sub === 'receipt') {
        if (z.reg.get(id)?.state !== 'INITIALIZED') return out(400, { message: 'Kasse nicht bereit' });
        const s = j.schema?.standard_v1, d2 = /^-?\d+\.\d{2}$/; if (!uuid.test(bid) || !s || !s.line_items.every(l => /^-?\d+(\.\d+)?$/.test(l.quantity) && l.text && d2.test(l.price_per_unit)) || !s.amounts_per_vat_rate.every(v => d2.test(v.amount) && v.vat_rate === 'ZERO')) return out(400, { message: 'Schema' });
        if (z.belege.has(bid)) return out(200, z.belege.get(bid));
        const b = { _id: bid, _type: 'RECEIPT', _env: 'TEST', receipt_type: j.receipt_type, receipt_number: String(++z.nr), time_signature: Math.floor(Date.now() / 1000), cash_register_serial_number: 'fiskaly-kassa-1', qr_code_data: `_R1-AT1_fiskaly-kassa-1_${z.nr}_2026-12-25T10:00:00_0,00_0,00_0,00_${s.amounts_per_vat_rate[0].amount.replace('.', ',')}_0,00_${'QUJD'.repeat(5)}_4f1c2a_${'Zm9v'.repeat(3)}_${'c2lnbmF0dXI'.repeat(8)}`, signed: true, amount: s.amounts_per_vat_rate[0].amount, text: s.line_items[0].text, pt: s.amounts_per_payment_type[0].payment_type }; z.belege.set(bid, b); return out(200, b);
      }
      if (q.method === 'GET') return m.has(id) ? out(200, m.get(id)) : out(404, { message: 'nicht da' });
      if (q.method === 'PUT') { const o = { _id: id, state: art === 'cash-register' ? 'CREATED' : z.pend ? 'PENDING' : 'CREATED', serial_number: 'fiskaly-kassa-1', ...j }; m.set(id, o); return out(200, o); }
      const o = m.get(id), folge = { CREATED: art === 'cash-register' ? 'REGISTERED' : 'INITIALIZED', REGISTERED: 'INITIALIZED' }; if (folge[o.state] !== j.state) return out(400, { message: `${o.state} → ${j.state}` }); o.state = j.state; return out(200, o);
    }
    if (dienst === 'zahlen') { const c = z.checkouts.get(rest[0]); if (q.method === 'POST') { c.status = 'PAID'; c.transaction_code = 'TCLINK'; r.writeHead(303, { Location: c.redirect_url }); return r.end(); } r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<form method="post"><button>Bezahlen</button></form>'); }
    out(404, {});
  });
  return new Promise(ok => srv.listen(port, '127.0.0.1', () => ok({ z, url: `http://127.0.0.1:${port}`, close: () => new Promise(o => { srv.closeAllConnections(); srv.close(o); }) })));
}
if (import.meta.main ?? process.argv[1]?.endsWith('dienste-attrappe.mjs')) { const a = await attrappe(+process.argv[2] || 8140); console.log(a.url); }
