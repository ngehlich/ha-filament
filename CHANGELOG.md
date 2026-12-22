# Changelog

## 0.8.3

- Eigenes Icon: Home Assistant zeigt es unter „Geräte & Dienste“ und im Marketplace statt des Platzhalters (ab Home Assistant 2026.3)

## 0.8.2

- Kein „Extern ohne Spule“ mehr zu Druckbeginn: Der K2 meldet den aktiven CFS-Slot oft erst Minuten nach dem Start. Der Verbrauch bis dahin wird jetzt zurückgehalten und dem ersten gemeldeten Slot zugeschrieben. Nur wenn während des ganzen Drucks kein Slot kommt, bleibt er wie bisher zum Zuordnen.

## 0.8.1

- Etikett nachträglich ändern: Beim Bearbeiten einer Spule gibt es jetzt das Feld „Etikett“. Ein vorgedrucktes Etikett scannen, dann bekommt die Spule diese Nummer (Verlauf, Druckaufträge und Foto ziehen mit).
- Freies Etikett gescannt: neben „Neue Spule mit diesem Etikett“ jetzt auch „Vorhandener Spule geben“.
- Unbekannter Herstellercode gescannt: „Vorhandener Spule zuordnen“ speichert ihn als Herstellercode einer vorhandenen Spule.

## 0.8.0

- Herstellercode lernt mit: Ist ein gescannter oder eingetippter Barcode schon von einer Spule bekannt, bietet das Formular „Daten übernehmen“ (Hersteller, Produkt, Material, Farbe, Gewichte, Preis, Foto).
- Scan eines bekannten Herstellercodes oben im Panel zeigt alle Spulen mit diesem Code und „Neue Spule wie diese“ (schon ausgefüllt).
- „Aus CFS übernehmen“: Liest der K2 eine Creality-RFID-Rolle im CFS, übernimmt das Formular Hersteller, Produkt (mit Katalog-Gewichten), Material, Farbe und den Slot als Ort.
- Bearbeiten einer vorhandenen Spule behält beim Neuaufbau (z. B. nach Code-Scan) die Eingaben.

## 0.7.0

- Spulenfoto: Im Spulenformular „Foto aufnehmen“ (Kamera, Kreis als Hilfe) oder „Aus Datei“. Das Panel schneidet die Bildmitte quadratisch aus und speichert sie als kleines JPEG (256 px) unter /config/filament/fotos.
- Überall, wo bisher der Farbpunkt war (Drucker, Lager, Boxen, Details, Etikettenauswahl), erscheint das runde Foto. Ohne Foto bleibt der Farbpunkt. Etiketten drucken weiter die Farbe.
- Farbe aus dem Foto: Ist noch keine Farbe eingetragen, wird sie übernommen, sonst per Knopf „Farbe übernehmen“.
- Fotos werden über einen Link mit geheimem Schlüssel je Spule ausgeliefert; beim Löschen der Spule wird das Foto mitgelöscht.

## 0.6.4

- Speichern in der HA-App behoben: Die App ersetzt per Polyfill die Feldliste von Formularen (form.elements), beim Durchlaufen kam „Method not implemented.“. Die Felder werden jetzt direkt gesucht.

## 0.6.3

- Speichern in der Android-App: Fehlermeldungen lösen keinen Folgefehler mehr aus (Scrollen zur Meldung war in der WebView nicht verfügbar und verdeckte die eigentliche Meldung „Method not implemented.“). Diagnose protokolliert Schritt und Stack.

## 0.6.2

- Diagnose: Das Panel schreibt Start, Speichern, gesendete Daten, Fehler und Neuladen ins HA-Protokoll (Logger custom_components.filament, „Panel: …“). Damit lässt sich klären, warum Speichern in der Android-App den Dialog schließt.

## 0.6.1

- Neue Spule speichern in der HA-App: Der Speichern-Knopf schickt kein Formular mehr ab, sondern speichert direkt. Kein Formular im Panel kann die Seite mehr neu laden (das schloss den Dialog ohne zu speichern).
- Das Panel bekommt je Version einen eigenen Elementnamen. Bisher lief nach einem Update in einer offen gebliebenen HA-App weiter der alte Code, bis die App ganz neu gestartet wurde.
- Doppeltes Antippen von Speichern legt keine zweite Spule an.

## 0.6.0

- Neues Ereignis `filament_spool_changed`, wenn eine Spule angelegt, in eine andere Box gelegt, archiviert, gelöscht oder umbenannt wird (mit Code, lesbarem Namen, Box, vorheriger Box). Damit lassen sich andere Lagerverwaltungen wie Grocy per Automation abgleichen. Drucker rein/raus löst kein Ereignis aus, die Spule gehört weiter zu ihrer Box.

## 0.5.2

- Spulenformular: Speichern wird sofort beim Öffnen verdrahtet, ein Fehler beim Aufbau des Formulars kann die Seite nicht mehr neu laden (vorher ging die Eingabe dann ohne Meldung verloren). Fehler beim Aufbau werden als Hinweis angezeigt.
- Ausgeblendete Felder (z. B. „Danach Etikett drucken“ bei gescanntem Etikett) bleiben wirklich ausgeblendet.

## 0.5.1

- Spule speichern: Formular prüft selbst statt per Browser-Validierung (die blieb in der HA-App ohne Meldung hängen). Fehler werden gut sichtbar am Speichern-Knopf und als Hinweis angezeigt.

## 0.5.0

- Filamentboxen als Lagerorte (Standard 4 Boxen mit je 6 Plätzen, in den Optionen änderbar). Der Lager-Tab zeigt jede Box mit ihren Spulen als Farbpunkte, freie Plätze gestrichelt.
- Box antippen: Inhalt, Spule einlagern (scannen oder aus „Ohne Box“ wählen), neue Spule direkt in die Box, Box-Etikett „BOX-1“ drucken. Scan eines Box-Etiketts öffnet die Box.
- Spulen merken sich ihre Box: Kommen sie aus dem Drucker (herausgenommen oder durch eine andere ersetzt), stehen sie wieder in ihrer Box.
- Sensor Bestand mit Attribut boxes (Spulen je Box).

## 0.4.0

- Kamera-Scanner: Dauer-Autofokus, Tippen ins Bild stellt an dieser Stelle scharf, Schärfe-Regler für manuellen Fokus, Zoom-Regler (Start 2×, damit man weiter weg halten kann), Licht und Auswahl der Rückkamera. Kamera und Zoom werden je Gerät gemerkt.
- Hat die Standardkamera keinen Autofokus (oft der Weitwinkel), sucht der Scanner selbst eine Rückkamera mit Autofokus.
- Höhere Auflösung (1920 × 1080) und schnellere Scan-Schleife.

## 0.3.0

- Etiketten vordrucken: Bogen mit freien Nummern (z. B. 24 für L7159) drucken, beim Anlegen einer Spule das Etikett scannen oder die Nummer eintippen. Die Spule bekommt dann genau diese Nummer.
- Scan eines freien Etiketts öffnet direkt „Neue Spule mit diesem Etikett“.
- Freie vorgedruckte Etiketten lassen sich nachdrucken, Etiketten mit Material/Farbe für vorhandene Spulen gibt es weiter unter „Für Spulen“.
- Aktion add_spool mit neuem Feld label.

## 0.2.0

- Herstellerkatalog aus SpoolmanDB: 89 Hersteller, 727 Produkte (1,75 mm). Hersteller, Produkt und Farbname per Auswahlliste, Material, Dichte, Nettogewicht, Leerspulengewicht und Farbe werden vorausgefüllt.
- Neues Feld „Produkt“ (Produktlinie, z. B. Hyper PLA), auch in Diensten add_spool/update_spool und in den Sensor-Attributen.
- Mehr Materialien in der Auswahl (u. a. PCTG, PP, POM, PVB, PEEK).

## 0.1.0

- Spulenlager mit eigenen Etiketten FIL-0001 … (Code 128), Druck auf Avery Zweckform L7159 (A4, 24 Etiketten) oder Einzeletikett 50 × 30 mm, Startposition für angebrochene Bögen.
- Scannen per Handykamera oder Handscanner, Herstellercode (EAN) zusätzlich hinterlegbar.
- Drucker und Slots aus ha_creality_ws automatisch erkannt (K2: CFS-Slots + extern, K1: extern).
- Verbrauch live je aktivem Slot abgebucht, Verbrauch aus leeren Slots nachträglich zuordnen.
- G-Code/3MF auslesen und abbuchen (OrcaSlicer, Creality Print, Bambu Studio, PrusaSlicer, Cura).
- Waage-Übernahme, Warnschwelle, Sensoren, Ereignisse filament_low und filament_job_finished.
