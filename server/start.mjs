// Startdaten einer neuen Werkstatt. Preise trägt die Werkstatt selbst ein.
const SVC = [
  ['Service', 'Nach Herstellervorgabe, mit Eintrag ins Serviceheft.', 'Öl und Ölfilter\nInnenraumfilter prüfen\nBremsen, Fahrwerk und Beleuchtung prüfen\nEintrag ins Serviceheft'],
  ['Pickerl § 57a', 'Begutachtung im Haus. Finden wir Mängel, bekommen Sie zuerst einen Preis.', 'Begutachtung nach § 57a\nPrüfgutachten zum Mitnehmen\nPlakette, wenn keine schweren Mängel vorliegen'],
  ['Ölwechsel', 'Öl nach Freigabe des Herstellers, Filter inklusive.', 'Bis 5 Liter Motoröl\nÖlfilter und Dichtring\nAltöl entsorgen\nServiceanzeige zurücksetzen'],
  ['Bremsen', 'Beläge, Scheiben und Bremsflüssigkeit.', 'Bremsbeläge einer Achse\nScheiben messen\nBremsflüssigkeit prüfen\nProbefahrt'],
  ['Reifen und Einlagerung', 'Wechsel, Auswuchten und Lagerung bis zur nächsten Saison.', 'Vier Räder wechseln\nLuftdruck einstellen\nProfiltiefe messen\nEinlagerung gegen Aufpreis'],
  ['Klimaservice', 'Kältemittel prüfen, auffüllen und Anlage desinfizieren.', 'Dichtheit prüfen\nKältemittel auffüllen\nVerdampfer desinfizieren\nKühlleistung messen'],
  ['Diagnose', 'Fehlerspeicher auslesen und Ursache finden.', 'Fehlerspeicher aller Steuergeräte\nUrsache eingrenzen\nPreis für die Reparatur'],
];

export const startW = (name, mail) => ({
  id: 'W', name, h: 'Ihr Auto ist bei uns in guten Händen',
  p: 'Service, Reparatur und Pickerl unter einem Dach. Festpreis vor Beginn der Arbeit, und Sie sprechen direkt mit dem Meister.',
  ban: '', banOn: false, lstOn: true, huOn: true, col: '#b9152b', tel: '', mail, adr: '', uid: '', own: '', fn: '', iban: '', logo: '', nameOn: true,
  about: 'Wir reparieren alle Marken. Sie bekommen vor jeder Arbeit einen Preis und nach jeder Arbeit die alten Teile gezeigt, wenn Sie möchten.',
  hrs: '', cc: 'AT', cap: 1, off: [], imp: '', dse: '',
  open: [0, 1, 2, 3, 4, 5, 6].map(i => ({ s: i === 0 ? 'zu' : i === 6 ? 'verein' : 'offen', f: '08:00', b: i === 5 ? '15:00' : '17:00' })),
  svc: SVC.map(([t, d, m], i) => ({ id: 's' + (i + 1), t, d, m, p: 0, on: true })),
});
