# Fantastische-Reiche-Scanner

Web-App fürs Handy: Karten von „Fantastische Reiche“ fotografieren statt eintippen. Die App erkennt
Ablage und Handkarten und übergibt sie an das Punkte-Tool.

## So geht's

1. **Einlernen (einmalig):** Jede Karte einmal mit der Kamera aufnehmen, danach „Sicherung speichern“.
2. **Ablage fotografieren**, erkannte Karten prüfen, übernehmen.
3. **Hand fotografieren**, prüfen, übernehmen. Die Punkte stehen sofort da.
4. Karten wie Gestaltwandler oder Spiegelung im Punkte-Tool entscheiden.
5. „Nächster Spieler“ leert nur die Hand, die Ablage bleibt.

Gute Fotos: von oben, Karten mit Abstand nebeneinander, keine Spiegelungen, ruhiger Untergrund.

Die Kartenfotos bleiben im Browser des Geräts und gehören wegen des Urheberrechts nicht in dieses Repository.

## Aufbau

- `index.html`, `stil.css`, `js/app.js`: Oberfläche
- `js/erkennung.js`: Bilderkennung mit OpenCV, läuft als Web Worker
- `js/rahmen.js`: Merkmalspunkte des gemeinsamen Kartenrahmens, zum Ausrichten der Karten
- `js/speicher.js`: Ablage der Referenzfotos (IndexedDB)
- `punkte/`: Punkte-Tool, angepasste Kopie von
  [fantasy-realms.github.io](https://github.com/fantasy-realms/fantasy-realms.github.io) (MIT, siehe `punkte/LICENSE`).
  Geändert: Deutsch als Standard, Rückweg zum Scanner, ohne Logos.
- `vendor/opencv.js`: [@techstark/opencv-js](https://github.com/TechStark/opencv-js) 4.10.0 (Apache 2.0)
- `sw.js`: Offline-Betrieb. Nach Änderungen `VERSION` erhöhen.

Kein Build nötig. Lokal starten: `python3 -m http.server`, dann <http://localhost:8000>.

Inoffizielles Fanprojekt, nicht verbunden mit WizKids oder dem deutschen Verlag.
