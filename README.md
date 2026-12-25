# Werkpult

Webseite und Verwaltung für Kfz-Werkstätten. Hier die Demo "Werkstatt am Kanal": Webseite mit Verwaltung für eine Kfz-Werkstatt in Österreich. Alle Namen, Nummern und Preise sind erfunden.

- Webseite: `/`
- Panel: `/panel/`
- Echter Betrieb mit Anmeldung, gemeinsamem Datenstand und Sicherung: [`server/`](server/README.md)

Eine einzelne HTML-Datei ohne Server. Eingaben bleiben im Browser des Besuchers (localStorage).

E-Rechnung als UBL-Datei: XRechnung 3.0 für Kunden in Deutschland, Peppol BIS Billing 3.0 für Kunden mit UID, sonst EN 16931. Export der Ausgangsrechnungen für DATEV (EXTF), BMD und RZL.

PDF: [jsPDF](https://github.com/parallax/jsPDF) (MIT) und Barlow (SIL OFL), beide in `vendor/` mit Lizenztext.

Belege lesen: [PDF.js](https://github.com/mozilla/pdf.js) und [Tesseract.js](https://github.com/naptha/tesseract.js) samt deutschen Sprachdaten (alle Apache 2.0), ebenfalls in `vendor/`. Das Lesen läuft im Browser, Dateien liegen nur in der IndexedDB des Besuchers.

KI: Ohne Schlüssel zeigt das Panel als "Demo" markierte Beispielantworten. Wer einen eigenen Claude-API-Schlüssel eingibt, schickt Belege und Fragen direkt vom Browser an Anthropic. Der Schlüssel steht nicht im Code, er liegt nur im localStorage. Für den echten Betrieb gehört er auf einen Server.

Aufträge, Unterschrift, Arbeitszeit, Team- und Hebebühnenplan, Fotos, Zulassungsschein lesen, Kassabuch, Mahnungen und Bankabgleich laufen ebenfalls nur im Browser. Das Kassabuch ist keine Registrierkasse nach RKSV. SMS und WhatsApp öffnen nur die App am Gerät.
