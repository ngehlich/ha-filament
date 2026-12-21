# Filament für Home Assistant

Spulenlager und Filamentverbrauch für 3D-Drucker, mit eigenen Barcode-Etiketten.

> **KI-Projekt:** Code und Dokumentation wurden mit Claude (Anthropic) geschrieben und mit automatisierten Tests geprüft.

Gedacht für Creality K1/K2 (Integration [ha_creality_ws](https://github.com/3dg1luk43/ha_creality_ws)), funktioniert aber auch ohne Drucker-Anbindung (G-Code oder von Hand).

## Was es kann

- **Spulenlager** mit Material, Hersteller, Farbe, Netto-/Leergewicht, Preis, Notiz. Jede Spule bekommt eine Nummer `FIL-0001`, `FIL-0002` …
- **Herstellerkatalog**: rund 90 Hersteller mit über 700 Produkten (z. B. Creality Hyper PLA, Bambu, Polymaker, Sunlu, eSun, Prusament, Extrudr, Das Filament). Beim Anlegen Hersteller und Produkt wählen, dann werden Material, Dichte, Nettogewicht, **Leerspulengewicht** und Farbe vorausgefüllt (soweit bekannt, bei gut 600 Produkten ist das Leergewicht hinterlegt). Eigene Eingaben sind weiter frei möglich.
- **Etiketten vordrucken**: Einen Bogen mit freien Nummern `FIL-0001` … (Code-128-Barcode) auf Vorrat drucken, Avery Zweckform L7159 (A4, 24 Etiketten 63,5 × 33,9 mm, Startposition wählbar für angebrochene Bögen) oder Einzeletikett 50 × 30 mm. Beim Anlegen einer Spule ein Etikett aufkleben und scannen, die Spule bekommt genau diese Nummer. Funktioniert auch für Fremdspulen ohne RFID. Etiketten mit Material und Farbe für vorhandene Spulen gehen weiterhin.
- **Scannen** mit Handykamera (live über HTTPS, sonst per Foto) oder per Handscanner (Tastatur-Modus). Herstellercodes (EAN) lassen sich zusätzlich hinterlegen. Im Live-Scan: Dauer-Autofokus, ins Bild tippen stellt an dieser Stelle scharf, Schärfe von Hand per Regler, Zoom, Licht und Wahl der Rückkamera (sofern Handy und Browser das anbieten; Auswahl wird gemerkt).
- **Filamentboxen**: Lagerorte Box 1 … (Anzahl und Plätze je Box in den Optionen, Standard 4 × 6). Der Lager-Tab zeigt jede Box mit ihren Spulen, Box-Etiketten „BOX-1“ zum Scannen. Spulen gehen nach dem Herausnehmen aus dem Drucker automatisch in ihre Box zurück.
- **Einlegen**: Spule einem Drucker-Slot zuordnen (K2: CFS-Slots 1–4 + extern, K1: extern). Drucker und Slots werden automatisch erkannt.
- **Verbrauch automatisch**: Jeder Zuwachs von „Used Material Length“ wird sofort der Spule im gerade aktiven Slot abgezogen (Länge → Gramm über Durchmesser und Dichte). Mehrfarbdrucke mit dem CFS werden damit richtig aufgeteilt. Lief ein Druck aus einem leeren Slot, lässt sich der Verbrauch im Verlauf nachträglich einer Spule zuordnen.
- **G-Code / 3MF**: Datei auswählen, die App liest den Verbrauch je Filament aus (OrcaSlicer, Creality Print, Bambu Studio, PrusaSlicer, Cura) und bucht ihn auf die gewählten Spulen. Die Datei wird nur im Browser gelesen.
- **Waage**: Gesamtgewicht von einem Waage-Sensor übernehmen, Leergewicht der Spule wird abgezogen.

## Entitäten

| Entität | Inhalt |
|---|---|
| `sensor.filament_<drucker>_slot_<n>` / `_extern` | Rest (g) der eingelegten Spule, Attribute Code, Material, Farbe, % |
| `sensor.filament_<drucker>_letzter_druck` | Verbrauch (g) des letzten Druckauftrags |
| `sensor.filament_bestand` | Filament im Lager gesamt (g), Attribut je Material |
| `sensor.filament_spulen_fast_leer` | Anzahl Spulen unter der Warnschwelle |

Spulenfotos: im Spulenformular „Foto aufnehmen“; gespeichert als 256-px-JPEG unter `/config/filament/fotos/`, angezeigt statt des Farbpunkts.

Ereignisse: `filament_low` (Spule unterschreitet die Warnschwelle), `filament_job_finished` (Druck beendet, mit Verbrauch je Spule), `filament_spool_changed` (Spule angelegt, umgelagert, archiviert, gelöscht oder umbenannt; Felder `action` added/moved/archived/removed/updated, `spool`, `number`, `code`, `title`, `box`, `previous_box`, `archived`, `removed`, `location`).

Aktionen: `filament.add_spool`, `update_spool`, `remove_spool`, `assign`, `consume`, `weigh`, `list`.

## Installation

HACS → Benutzerdefinierte Repositories → dieses Repository (Typ Integration) → installieren → Home Assistant neu starten → Integration „Filament“ hinzufügen. Optional Waage, Warnschwelle und automatische Abbuchung unter „Konfigurieren“.

Daten liegen in `/config/.storage/filament` und sind Teil jeder Sicherung.

## Lizenz

GPL-3.0. Enthält zxing-wasm (MIT) für den Kamera-Scanner. Der Herstellerkatalog (`catalog.json`) stammt aus [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) (MIT) und wird mit `python scripts/build_catalog.py <pfad-zu-SpoolmanDB>` neu erzeugt.
