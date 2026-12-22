# Werkstatt am Kanal

Demo einer Webseite mit Verwaltung für eine Kfz-Werkstatt in Österreich. Alle Namen, Nummern und Preise sind erfunden.

- Webseite: `/`
- Panel: `/panel/`

Eine einzelne HTML-Datei ohne Server. Eingaben bleiben im Browser des Besuchers (localStorage).

PDF: [jsPDF](https://github.com/parallax/jsPDF) (MIT) und Barlow (SIL OFL), beide in `vendor/` mit Lizenztext.

Belege lesen: [PDF.js](https://github.com/mozilla/pdf.js) und [Tesseract.js](https://github.com/naptha/tesseract.js) samt deutschen Sprachdaten (alle Apache 2.0), ebenfalls in `vendor/`. Das Lesen läuft im Browser, Dateien werden nicht hochgeladen und liegen nur in der IndexedDB des Besuchers.
