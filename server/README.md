# Werkpult-Server

Macht aus der Demo den echten Betrieb: Anmeldung, gemeinsamer Datenstand für mehrere Geräte, Dateien, Termine von der Webseite, tägliche Sicherung. Ein Server bedient mehrere Werkstätten, jede unter ihrer eigenen Adresse und mit getrennten Daten.

Braucht Node ab 22.13, sonst keine Pakete. Die Daten liegen in einer SQLite-Datei.

## Aufsetzen

1. Domain auf den Server zeigen lassen und in `Caddyfile` eintragen.
2. `mkdir -p server/backup && chown 1000:1000 server/backup`
3. `docker compose -f server/compose.yaml up -d --build`
4. Werkstatt anlegen, das Kennwort wird einmal angezeigt:

```
docker compose -f server/compose.yaml exec werkpult node server/werkpult.mjs add --host=muster.example.at --name="Kfz Muster" --login=chef --person="Max Muster" --mail=office@example.at
```

Panel: `https://muster.example.at/#panel`. Vor dem Start im Panel ausfüllen: Firmendaten, Preise, Impressum, Datenschutzerklärung und bei einem Wechsel unter dem Jahr die letzte Rechnungsnummer.

## Rollen

- **Chef**: alles.
- **Team**: keine Eingangsbelege, keine Webseite, Aktionen, Anzeigen und Firmendaten, kein Löschen von Kunden, Fahrzeugen, Arbeiten und Teilen.

Der Server prüft die Rechte, nicht nur der Browser. Ausgestellte Rechnungen und Kassaeinträge lassen sich nicht ändern oder löschen, Nummern vergibt der Server fortlaufend.

## Sicherung

Einmal am Tag entsteht `backup/JJJJ-MM-TT` mit Datenbank und Dateien. Jede Sicherung wird gleich geöffnet und geprüft. 30 Tage bleiben erhalten (`WERKPULT_BACKUP_DAYS`).

Der Ordner liegt auf demselben Rechner. Er muss zusätzlich an einen anderen Ort, zum Beispiel über die Backup-Funktion des Hosters oder `rsync`.

Rücksichern:

```
docker compose -f server/compose.yaml stop werkpult
docker compose -f server/compose.yaml run --rm werkpult node server/werkpult.mjs backups
docker compose -f server/compose.yaml run --rm werkpult node server/werkpult.mjs restore 2027-01-31
docker compose -f server/compose.yaml start werkpult
```

Der alte Stand bleibt als `vor-restore-…` im Datenordner. Eine Rücksicherung betrifft alle Werkstätten auf dem Server.

## Befehle

`add`, `list`, `reset --host=… --login=…` (neues Kennwort), `backup`, `backups`, `restore JJJJ-MM-TT`

## Lokal ausprobieren

```
export WERKPULT_DEV=1 WERKPULT_DATA=/tmp/werkpult
node server/werkpult.mjs add --host=localhost --name="Test" --login=chef
node server/werkpult.mjs
```

`WERKPULT_DEV=1` erlaubt die Anmeldung ohne HTTPS und gehört nicht in den Betrieb.

## Verbindungen

Jede Werkstatt verbindet ihre eigenen Konten im Panel unter „Verbindungen“, nur der Chef darf das.

| Dienst | Wofür | Was man braucht |
|---|---|---|
| [seven.io](https://seven.io) | SMS per Knopf oder von selbst: Termin am nächsten Tag, Auto fertig, Pickerl fällig | API-Schlüssel, Guthaben |
| [SumUp](https://developer.sumup.com) | Zahlungslink und Kartenterminal Solo, Rechnung wird von selbst bezahlt | Geheimer API-Schlüssel, Händlercode |
| [fiskaly SIGN AT](https://www.fiskaly.com) | Registrierkasse nach RKSV, signierte Belege mit QR-Code, DEP7 | API Key und Secret, UID, Registrierkassen-Webservice-Benutzer aus FinanzOnline |

- Schlüssel stehen nur verschlüsselt in der Datenbank (AES-256-GCM). Der Hauptschlüssel liegt in `data/schluessel` oder kommt aus `WERKPULT_KEY` (mindestens 32 Zeichen). Er ist nicht in der Sicherung: auf einem neuen Rechner entweder die Datei getrennt mitnehmen oder die Schlüssel im Panel neu eingeben.
- SMS: Pickerl-Erinnerungen nur mit Einwilligung, Tagesgrenze einstellbar. Bleibt eine Antwort aus, wird nicht von selbst noch einmal gesendet.
- SumUp: Eine Zahlung zählt erst, wenn der Server sie bei SumUp abgefragt hat. Rückzahlungen macht man in der SumUp-App.
- Kasse: Barzahlungen und Kartenzahlungen vor Ort bekommen einen Beleg mit Verweis auf die Rechnungsnummer und dem Bruttobetrag zu 0 % (BMF-Erlass zur Einzelaufzeichnungs-, Registrierkassen- und Belegerteilungspflicht, Abschnitt 2.4.11). Zahlungen über den Link gelten nicht als Barumsatz. Fällt der Dienst aus, trägt der Beleg „Sicherheitseinrichtung ausgefallen“ und wird mit derselben Kennung nachgeholt. Das DEP7 landet einmal im Monat bei den Dateien und damit in der Sicherung.
- Vor dem ersten echten Beleg mit einem Testkonto von fiskaly beginnen und den Ablauf mit der Steuerberatung abstimmen.

## Tests

`node --test server/test/*.test.mjs`

`server/test/dienste-attrappe.mjs` spielt seven.io, SumUp und fiskaly nach. Mit echten Konten ist noch nichts getestet.

## Noch nicht enthalten

Direkter Datenaustausch mit Teilelieferanten, Audatex/DAT und § 57a-Programmen. Die Werkstatt trägt ihre Seiten unter „Verbindungen“ ein, der Knopf öffnet sie und kopiert die passende Nummer. Meldungen über neue Termine kommen nur, solange das Panel offen ist.
