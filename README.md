# Fantastische-Reiche-Scanner

Punktetool für „Fantastische Reiche“ mit Kamera: Aufbau und Bedienung wie das Original
[fantasy-realms.github.io](https://github.com/fantasy-realms/fantasy-realms.github.io), dazu lassen sich
Hand und Ablage per Foto einscannen.

## So geht's

1. **Einlernen (einmalig):** „Karten einlernen“ antippen, jede Karte aufnehmen, danach „Sicherung speichern“.
2. **Ablage** wählen, „Ablage scannen“, erkannte Karten prüfen, übernehmen.
3. **Hand** wählen, „Hand scannen“, prüfen, übernehmen.
4. Verfluchte Gegenstände und einzelne Karten links in der Liste antippen. Antippen in der Hand entfernt sie.
5. „Nächster Spieler“ leert nur die Hand, die Ablage bleibt. ↻ leert alles.

Gute Fotos: von oben, Karten mit Abstand nebeneinander, keine Spiegelungen, ruhiger Untergrund.

Die Kartenfotos bleiben im Browser des Geräts und gehören wegen des Urheberrechts nicht in dieses Repository.

## Karten-Link

`karten.bin` enthält die Referenzfotos verschlüsselt (AES-256-GCM). Wer die App über den geheimen Link
(`…/#karten=<Schlüssel>`) öffnet, bekommt die Karten automatisch. Der Schlüssel gehört nicht in dieses Repository.

## Aufbau

- `index.html`, `js/app.js`, `js/deck.js`, `js/hand.js`, `js/discard.js`, `css/style.css`, `i18n/`, `sound/`:
  Punktetool aus dem Original (MIT, siehe `LICENSE`). Geändert: Deutsch und Erweiterung als Standard,
  letzter Stand bleibt erhalten, „Nächster Spieler“, eigener Schriftzug statt der Logos.
- Promokarten Hofnarr und Phönix sind ausgeblendet, einstellbar oben bei `var deck` in `js/deck.js`.
- `js/scanner.js`, `css/scanner.css`: Kamera-Zusatz
- `js/erkennung.js`: Bilderkennung mit OpenCV, läuft als Web Worker
- `js/rahmen.js`: Merkmalspunkte des gemeinsamen Kartenrahmens, zum Ausrichten der Karten
- `js/speicher.js`: Ablage der Referenzfotos (IndexedDB)
- `vendor/opencv.js`: [@techstark/opencv-js](https://github.com/TechStark/opencv-js) 4.10.0 (Apache 2.0)
- `sw.js`: Offline-Betrieb. Nach Änderungen `VERSION` erhöhen.

Kein Build nötig. Lokal starten: `python3 -m http.server`, dann <http://localhost:8000>.

Inoffizielles Fanprojekt, nicht verbunden mit WizKids oder dem deutschen Verlag.
