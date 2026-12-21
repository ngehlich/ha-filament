"""Konstanten der Filament-Integration."""
from __future__ import annotations

from pathlib import Path

DOMAIN = "filament"
VERSION = "0.7.0"
STORAGE_VERSION = 1

SIGNAL_CHANGED = f"{DOMAIN}_changed"
REGISTERED = f"{DOMAIN}_registered"

PANEL_URL = "filament"
STATIC_URL = "/filament_static/filament-panel.js"
PANEL_FILE = Path(__file__).parent / "filament-panel.js"
SCANNER_URL = "/filament_static/scanner"
SCANNER_DIR = Path(__file__).parent / "scanner"
# Hersteller/Produkte/Leergewichte aus SpoolmanDB (MIT), erzeugt mit scripts/build_catalog.py
CATALOG_URL = "/filament_static/catalog.json"
CATALOG_FILE = Path(__file__).parent / "catalog.json"

# Etiketten-Code: FIL-0001, FIL-0002, …
CODE_PREFIX = "FIL-"

# Ort einer Spule, die in keinem Drucker steckt.
SHELF = "regal"

# Optionen
CONF_SCALE = "scale_entity"
CONF_LOW = "low_threshold"
CONF_AUTO = "auto_track"
DEFAULT_LOW = 150
CONF_BOXES = "boxes"
CONF_BOX_SIZE = "box_size"
DEFAULT_BOXES = 4
DEFAULT_BOX_SIZE = 6
BOX_PREFIX = "box:"   # Lagerort Box: "box:1" …
DEFAULT_DIAMETER = 1.75
DEFAULT_WEIGHT = 1000

# Dichte in g/cm³ (Herstellerangaben gängiger Filamente, gerundet).
DENSITY = {
    "PLA": 1.24,
    "PLA+": 1.24,
    "PLA-CF": 1.29,
    "SILK": 1.24,
    "PETG": 1.27,
    "PETG-CF": 1.30,
    "PET": 1.27,
    "ABS": 1.04,
    "ASA": 1.07,
    "TPU": 1.21,
    "PA": 1.14,
    "PA-CF": 1.20,
    "PC": 1.20,
    "PVA": 1.23,
    "HIPS": 1.04,
}
DEFAULT_DENSITY = 1.24

# Druckerstatus aus ha_creality_ws, bei denen ein Druckauftrag zu Ende ist.
FINISHED = ("completed", "stopped", "error")

# So viele Druckaufträge bleiben im Verlauf, so viele Buchungen je Spule.
MAX_JOBS = 300
MAX_HISTORY = 200
