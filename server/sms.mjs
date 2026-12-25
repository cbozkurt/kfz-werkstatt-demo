// SMS-Texte und Handynummern.
import { day, total, fee } from './regeln.mjs';

/** Handynummer in internationaler Form, sonst '' (Festnetz kann keine SMS empfangen) */
export function handy(tel, cc = 'AT') {
  let n = String(tel || '').replace(/\(0\)/g, '').replace(/[^\d+]/g, '').replace(/^00/, '+');
  if (/^0/.test(n)) n = (cc === 'DE' ? '+49' : '+43') + n.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(n)) return '';
  if (n.startsWith('+43')) return /^\+436[5-9]\d{6,}$/.test(n) ? n : '';
  if (n.startsWith('+49')) return /^\+491[5-7]\d{7,}$/.test(n) ? n : '';
  return n;
}
const GSM = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà", EXT = '^{}\\[~]|€';
/** Türkische und andere Sonderzeichen vereinfachen: Mit ihnen passen nur 70 statt 160 Zeichen in eine SMS */
export const gsm = s => [...s.replace(/[„“”«»]/g, '"').replace(/[’‘]/g, "'").replace(/[–—]/g, '-').replace(/ı/g, 'i').replace(/İ/g, 'I')].map(c => GSM.includes(c) || EXT.includes(c) ? c : (b => GSM.includes(b) ? b : c)(c.normalize('NFD')[0])).join('');
export function parts(s) {
  const uni = [...s].some(c => !GSM.includes(c) && !EXT.includes(c)), n = uni ? s.length : [...s].reduce((a, c) => a + (EXT.includes(c) ? 2 : 1), 0);
  return { n, parts: uni ? (n <= 70 ? 1 : Math.ceil(n / 67)) : (n <= 160 ? 1 : Math.ceil(n / 153)), uni };
}
const eur = n => n.toFixed(2).replace('.', ',') + ' EUR';
export function smsText({ ty, w, t, j, r, v, k, url }) {
  const lg = ['tr', 'en'].includes(k.lg) ? k.lg : 'de', T = (d, a, e) => lg === 'tr' ? a : lg === 'en' ? e : d, L = { de: 'de-AT', tr: 'tr-TR', en: 'en-GB' }[lg];
  const end = `${w.name}${w.tel ? ', ' + w.tel : ''}`, kz = v?.kz || t?.kz || '';
  let b = '';
  if (ty === 'apt') { const d = day(t.date).toLocaleDateString(L, { weekday: 'long', day: 'numeric', month: 'long' }); b = T(`Erinnerung: Ihr Termin ist am ${d} um ${t.time} Uhr${kz ? ` (${kz})` : ''}. Falls Sie verhindert sind, bitte kurz melden.`, `Hatırlatma: randevunuz ${d} saat ${t.time}${kz ? ` (${kz})` : ''}. Gelemezseniz lütfen haber verin.`, `Reminder: your appointment is on ${d} at ${t.time}${kz ? ` (${kz})` : ''}. If you cannot make it, please let us know.`); }
  if (ty === 'ord' || ty === 'rdy') b = T(`Ihr Auto ${kz} ist fertig und kann abgeholt werden. Gesamtbetrag: ${eur(total(j))}.`, `${kz} plakalı aracınız hazır, gelip alabilirsiniz. Toplam: ${eur(total(j))}.`, `Your car ${kz} is ready for collection. Total: ${eur(total(j))}.`);
  if (ty === 'pk') { const m = day(v.hu + '-01').toLocaleDateString(L, { month: 'long', year: 'numeric' }); b = T(`Das Pickerl für ${kz} ist bis ${m} gelocht. Gern machen wir die Begutachtung, bitte rufen Sie uns für einen Termin an.`, `${kz} plakalı aracınızın Pickerl ayı ${m}. Muayene randevusu için bizi arayabilirsiniz.`, `The Pickerl for ${kz} is due in ${m}. Please call us for an inspection appointment.`); }
  if (ty === 'inv') b = T(`Rechnung ${r.no} über ${eur(total(r) + fee(r))} ist noch offen.${url ? ` Mit Karte zahlen: ${url}` : ' Falls schon bezahlt, bitte ignorieren.'}`, `${r.no} numaralı ${eur(total(r) + fee(r))} tutarındaki fatura henüz ödenmedi.${url ? ` Kartla ödeme: ${url}` : ' Ödediyseniz dikkate almayın.'}`, `Invoice ${r.no} for ${eur(total(r) + fee(r))} is still open.${url ? ` Pay by card: ${url}` : ' If already paid, please ignore.'}`);
  if (ty === 'pay' && url) b = T(`Rechnung ${r.no}, ${eur(total(r) + fee(r))}. Hier mit Karte zahlen: ${url}`, `Fatura ${r.no}, ${eur(total(r) + fee(r))}. Kartla ödeme: ${url}`, `Invoice ${r.no}, ${eur(total(r) + fee(r))}. Pay by card here: ${url}`);
  return b && gsm(`${b}\n${end}`);
}
