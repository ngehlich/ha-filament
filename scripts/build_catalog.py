"""Baut custom_components/filament/catalog.json aus SpoolmanDB (MIT, github.com/Donkie/SpoolmanDB).

Aufruf: python scripts/build_catalog.py <pfad-zu-SpoolmanDB>
Nur 1,75-mm-Filamente; je Hersteller Produkte mit Material, Dichte,
Gewichten (netto, Leerspule) und Farben.
"""
from __future__ import annotations

import glob
import json
import re
import subprocess
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "custom_components" / "filament" / "catalog.json"


def num(v):
    """1000.0 → 1000, damit die Datei klein bleibt."""
    return int(v) if isinstance(v, float) and v.is_integer() else v


def main(src: str) -> None:
    vendors: dict[str, list] = {}
    for f in sorted(glob.glob(f"{src}/filaments/*.json"), key=str.lower):
        data = json.load(open(f, encoding="utf-8"))
        prods = []
        for p in data["filaments"]:
            if 1.75 not in p.get("diameters", [1.75]):
                continue
            name = re.sub(r"\s+", " ", p["name"].replace("{color_name}", "")).strip(" -")
            if p["material"].lower() not in name.lower():
                name = f"{name} {p['material']}".strip()
            weights = [[num(w.get("weight")), num(w.get("spool_weight"))] for w in p.get("weights", []) if w.get("weight")]
            colors = []
            for c in p.get("colors", []):
                hx = c.get("hex") or (c.get("hexes") or [None])[0]
                if c.get("name"):
                    colors.append([c["name"], f"#{hx.lower()}" if hx else None])
            same = next((x for x in prods if x["n"] == name and x["m"] == p["material"]), None)
            if same:  # gleiche Produktlinie in mehreren Einträgen (z. B. je Spulengröße) zusammenführen
                same["w"] += [w for w in weights if w not in same["w"]]
                same["c"] += [c for c in colors if c[0] not in {x[0] for x in same["c"]}]
                continue
            prods.append({"n": name, "m": p["material"], "d": p.get("density"), "w": weights, "c": colors})
        if prods:
            vendors[data["manufacturer"]] = prods
    mats = [{"m": m["material"], "d": m.get("density")} for m in json.load(open(f"{src}/materials.json", encoding="utf-8"))]
    try:
        rev = subprocess.run(["git", "-C", src, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    except OSError:
        rev = ""
    out = {"source": "SpoolmanDB (MIT) https://github.com/Donkie/SpoolmanDB", "revision": rev, "materials": mats, "vendors": vendors}
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(vendors)} Hersteller, {sum(len(v) for v in vendors.values())} Produkte → {OUT} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main(sys.argv[1])
