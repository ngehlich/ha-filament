"""Speicher für Spulen, Druckaufträge und Zählerstände in /config/.storage/filament."""
from __future__ import annotations

import asyncio
import math
import uuid
from typing import Any, Callable

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import (
    CODE_PREFIX,
    DEFAULT_DENSITY,
    DEFAULT_DIAMETER,
    DEFAULT_WEIGHT,
    DENSITY,
    DOMAIN,
    MAX_HISTORY,
    MAX_JOBS,
    BOX_PREFIX,
    SHELF,
    SIGNAL_CHANGED,
    STORAGE_VERSION,
)

TEXT_FIELDS = ("material", "vendor", "product", "name", "color", "note", "barcode", "purchased")
NUM_FIELDS = ("diameter", "density", "initial_weight", "spool_weight", "remaining", "price")
EDITABLE = TEXT_FIELDS + NUM_FIELDS + ("archived",)


def density_for(material: str | None) -> float:
    if not material:
        return DEFAULT_DENSITY
    key = material.strip().upper().replace(" ", "-")
    if key in DENSITY:
        return DENSITY[key]
    for name, dens in DENSITY.items():  # "PLA Matte" → PLA
        if key.startswith(name):
            return dens
    return DEFAULT_DENSITY


def grams_from_mm(mm: float, diameter: float | None, density: float | None) -> float:
    """Filamentlänge (mm) → Gewicht (g)."""
    d = diameter or DEFAULT_DIAMETER
    area_mm2 = math.pi * (d / 2) ** 2
    return mm * area_mm2 * (density or DEFAULT_DENSITY) / 1000


def spool_code(sid: str) -> str:
    return f"{CODE_PREFIX}{sid}"


def spool_title(spool: dict[str, Any]) -> str:
    """Lesbarer Name, z. B. „FIL-0012 Sunlu PLA Gelb“."""
    parts: list[str] = [spool.get("code") or spool_code(spool["id"])]
    main = spool.get("product") or spool.get("name") or ""
    mat = spool.get("material") or ""
    if mat and mat.lower() not in main.lower():
        main = f"{mat} {main}".strip()
    for part in (spool.get("vendor"), main, spool.get("color")):
        part = (part or "").strip()
        if part.startswith("#"):  # Farbe als Hex-Wert: nicht lesbar
            continue
        if part and part.lower() not in " ".join(parts).lower():
            parts.append(part)
    return " ".join(parts)


def box_number(location: str | None) -> int | None:
    if location and location.startswith(BOX_PREFIX):
        try:
            return int(location[len(BOX_PREFIX):])
        except ValueError:
            return None
    return None


def location_key(printer: str, slot: str) -> str:
    return f"{printer}:{slot}"


def _num(v: Any) -> float | None:
    if v is None or v == "":
        return None
    return round(float(v), 2)


class FilamentStore:
    """Alle Daten; Änderungen werden gebündelt gespeichert und gemeldet."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, DOMAIN, private=True, atomic_writes=True
        )
        self.lock = asyncio.Lock()
        self.spools: dict[str, dict[str, Any]] = {}
        self.jobs: list[dict[str, Any]] = []
        self.tracker: dict[str, dict[str, Any]] = {}
        self.next_id = 1
        # Höchste Etikettennummer, die schon (vor)gedruckt wurde.
        self.labels_upto = 0
        self._notify_unsub: Callable[[], None] | None = None
        # Wird beim Unterschreiten der Warnschwelle aufgerufen (spool).
        self.on_low: Callable[[dict[str, Any]], None] | None = None
        self.low_threshold: float = 0
        self.auto_track = True
        # Wird bei neuer/umgelagerter/archivierter/gelöschter Spule aufgerufen (Ereignisdaten).
        self.on_spool_changed: Callable[[dict[str, Any]], None] | None = None
        self._snap: dict[str, tuple] = {}
        self._announce_unsub: Callable[[], None] | None = None

    # --- Laden/Speichern ---------------------------------------------------

    async def async_load(self) -> None:
        data = await self._store.async_load()
        if data:
            self.spools = data.get("spools", {})
            self.jobs = data.get("jobs", [])
            self.tracker = data.get("tracker", {})
            self.next_id = data.get("next_id", 1)
            self.labels_upto = data.get("labels_upto", 0)
        self._snap = {sid: self._key(sp) for sid, sp in self.spools.items()}

    def _data(self) -> dict[str, Any]:
        return {
            "spools": self.spools,
            "jobs": self.jobs,
            "tracker": self.tracker,
            "next_id": self.next_id,
            "labels_upto": self.labels_upto,
        }

    async def _commit(self) -> None:
        await self._store.async_save(self._data())
        async_dispatcher_send(self.hass, SIGNAL_CHANGED)
        # Kurz sammeln: „anlegen + in Box legen“ ergibt ein einziges Ereignis.
        if self._announce_unsub is None:

            @callback
            def _later(_now: Any) -> None:
                self._announce_unsub = None
                self._announce()

            self._announce_unsub = async_call_later(self.hass, 1, _later)

    @staticmethod
    def _key(spool: dict[str, Any]) -> tuple:
        """Was für Lagerverwaltungen (z. B. Grocy) zählt: Box, Archiv, Name."""
        return (spool.get("home"), bool(spool.get("archived")), spool_title(spool))

    def _announce(self) -> None:
        """Ereignis für jede Spule, deren Box, Archivstatus oder Name sich geändert hat."""
        old, new = self._snap, {sid: self._key(sp) for sid, sp in self.spools.items()}
        self._snap = new
        if not self.on_spool_changed:
            return
        for sid in sorted(set(old) | set(new)):
            before, after = old.get(sid), new.get(sid)
            if before == after:
                continue
            spool = self.spools.get(sid) or {"id": sid, "code": spool_code(sid)}
            if after is None:
                action = "removed"
            elif before is None:
                action = "added"
            elif after[1] and not before[1]:
                action = "archived"
            elif after[0] != before[0]:
                action = "moved"
            else:
                action = "updated"
            self.on_spool_changed(
                {
                    "action": action,
                    "spool": sid,
                    "number": int(sid),
                    "code": spool.get("code") or spool_code(sid),
                    "title": spool_title(spool),
                    "material": spool.get("material"),
                    "vendor": spool.get("vendor"),
                    "product": spool.get("product"),
                    "color": spool.get("color"),
                    "remaining": spool.get("remaining"),
                    "location": spool.get("location"),
                    "home": after[0] if after else None,
                    "box": box_number(after[0]) if after else None,
                    "previous_box": box_number(before[0]) if before else None,
                    "archived": bool(after and after[1]),
                    "removed": after is None,
                }
            )

    @callback
    def schedule_save(self) -> None:
        """Für häufige Änderungen während eines Drucks: gebündelt speichern und melden."""
        self._store.async_delay_save(self._data, 15)
        if self._notify_unsub is None:

            @callback
            def _notify(_now: Any) -> None:
                self._notify_unsub = None
                async_dispatcher_send(self.hass, SIGNAL_CHANGED)

            self._notify_unsub = async_call_later(self.hass, 5, _notify)

    async def async_flush(self) -> None:
        if self._announce_unsub:
            self._announce_unsub()
            self._announce_unsub = None
            self._announce()
        if self._notify_unsub:
            self._notify_unsub()
            self._notify_unsub = None
        await self._store.async_save(self._data())

    # --- Spulen ------------------------------------------------------------

    @staticmethod
    def _clean(fields: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for key in EDITABLE:
            if key not in fields:
                continue
            val = fields[key]
            if key in NUM_FIELDS:
                val = _num(val)
                if val is not None and val < 0:
                    raise ValueError(f"{key} darf nicht negativ sein")
            elif key == "archived":
                val = bool(val)
            elif key == "color" and isinstance(val, str):
                val = val.strip().lower() or None
                if val and not val.startswith("#"):
                    val = "#" + val
            elif key == "barcode" and isinstance(val, str):
                val = "".join(val.split()) or None
            elif isinstance(val, str):
                val = val.strip() or None
            out[key] = val
        return out

    @staticmethod
    def label_number(ref: Any) -> int:
        """„FIL-0007“, „fil-7“ oder „7“ → 7."""
        up = "".join(str(ref).split()).upper()
        if up.startswith(CODE_PREFIX):
            up = up[len(CODE_PREFIX):]
        if not up.isdigit() or not 0 < int(up) < 100000:
            raise ValueError(f"{ref} ist kein Filament-Etikett (FIL-0001 …)")
        return int(up)

    def free_labels(self) -> list[int]:
        """Vorgedruckte Etiketten, die noch keiner Spule gehören."""
        return [n for n in range(1, self.labels_upto + 1) if f"{n:04d}" not in self.spools]

    async def async_reserve_labels(self, count: int) -> list[int]:
        """Nummern für einen Bogen Etiketten zum Vordrucken."""
        count = max(1, min(240, int(count)))
        async with self.lock:
            start = max(self.next_id, self.labels_upto + 1)
            self.labels_upto = start + count - 1
            self.next_id = self.labels_upto + 1
            await self._commit()
        return list(range(start, start + count))

    async def async_add(self, fields: dict[str, Any], label: Any = None) -> dict[str, Any]:
        """Neue Spule. label = vorgedrucktes Etikett, sonst die nächste freie Nummer."""
        data = self._clean(fields)
        if not data.get("material"):
            raise ValueError("Material fehlt")
        num = self.label_number(label) if label not in (None, "") else None
        async with self.lock:
            if num is not None:
                sid = f"{num:04d}"
                if sid in self.spools:
                    raise ValueError(f"Etikett {spool_code(sid)} gehört schon einer Spule")
                self.next_id = max(self.next_id, num + 1)
                self.labels_upto = max(self.labels_upto, num)
            else:
                sid = f"{self.next_id:04d}"
                while sid in self.spools:
                    self.next_id += 1
                    sid = f"{self.next_id:04d}"
                self.next_id += 1
            spool: dict[str, Any] = {k: None for k in EDITABLE}
            spool.update(data)
            spool["material"] = spool["material"].upper() if len(spool["material"]) <= 8 else spool["material"]
            spool["diameter"] = spool["diameter"] or DEFAULT_DIAMETER
            spool["density"] = spool["density"] or density_for(spool["material"])
            spool["initial_weight"] = spool["initial_weight"] or DEFAULT_WEIGHT
            if spool["remaining"] is None:
                spool["remaining"] = spool["initial_weight"]
            spool.update(
                id=sid,
                code=spool_code(sid),
                archived=bool(spool.get("archived")),
                location=SHELF,
                created=dt_util.now().isoformat(timespec="seconds"),
                last_used=None,
                history=[],
            )
            self.spools[sid] = spool
            await self._commit()
        return spool

    async def async_update(self, sid: str, fields: dict[str, Any]) -> dict[str, Any]:
        async with self.lock:
            spool = self._get(sid)
            data = self._clean(fields)
            old_remaining = spool.get("remaining")
            spool.update(data)
            if "remaining" in data and data["remaining"] != old_remaining:
                self._log(spool, "korrektur", round((old_remaining or 0) - (data["remaining"] or 0), 1))
            if data.get("archived"):
                spool["location"] = SHELF
                spool["home"] = None
            await self._commit()
        return spool

    async def async_relabel(self, sid: str, label: Any) -> dict[str, Any]:
        """Spule bekommt nachträglich ein anderes (vorgedrucktes) Etikett, d. h. eine neue Nummer."""
        num = self.label_number(label)
        new = f"{num:04d}"
        async with self.lock:
            spool = self._get(sid)
            if new == sid:
                return spool
            if new in self.spools:
                raise ValueError(f"Etikett {spool_code(new)} gehört schon einer Spule")
            del self.spools[sid]
            spool.update(id=new, code=spool_code(new))
            self.spools[new] = spool
            self.next_id = max(self.next_id, num + 1)
            self.labels_upto = max(self.labels_upto, num)
            for job in self.jobs:
                for use in job.get("usage", []):
                    if use.get("spool") == sid:
                        use["spool"] = new
            await self._commit()
        return spool

    async def async_set_photo(self, sid: str, token: str | None) -> dict[str, Any]:
        async with self.lock:
            spool = self._get(sid)
            spool["photo"] = token
            await self._commit()
        return spool

    async def async_remove(self, sid: str) -> None:
        async with self.lock:
            self._get(sid)
            del self.spools[sid]
            for job in self.jobs:
                for use in job.get("usage", []):
                    if use.get("spool") == sid:
                        use["spool_deleted"] = True
            await self._commit()

    @staticmethod
    def _back(spool: dict[str, Any]) -> str:
        """Wohin eine Spule zurückgeht, wenn sie aus dem Drucker kommt: ihre Box, sonst Regal."""
        return spool.get("home") or SHELF

    async def async_assign(self, sid: str, location: str) -> dict[str, Any]:
        """Spule an einen Ort legen (Drucker-Slot, Box oder Regal). Ein Drucker-Slot fasst eine Spule."""
        async with self.lock:
            spool = self._get(sid)
            is_box = location.startswith(BOX_PREFIX)
            if location != SHELF and not is_box:
                for other in self.spools.values():
                    if other["id"] != sid and other.get("location") == location:
                        other["location"] = self._back(other)
            # Box merken, damit die Spule nach dem Druck wieder dorthin zurückgeht
            if is_box:
                spool["home"] = location
            elif location == SHELF:
                spool["home"] = None
            spool["location"] = location
            if location != SHELF:
                spool["archived"] = False
            await self._commit()
        return spool

    async def async_unassign_location(self, location: str) -> None:
        async with self.lock:
            for spool in self.spools.values():
                if spool.get("location") == location:
                    spool["location"] = self._back(spool)
            await self._commit()

    async def async_consume(
        self,
        sid: str,
        grams: float,
        kind: str = "manuell",
        note: str | None = None,
        file: str | None = None,
    ) -> dict[str, Any]:
        async with self.lock:
            spool = self._get(sid)
            self._deduct(spool, grams, kind, note=note, file=file)
            await self._commit()
        return spool

    async def async_set_weight(self, sid: str, gross: float) -> dict[str, Any]:
        """Gewogenes Gesamtgewicht (mit Leerspule) übernehmen."""
        async with self.lock:
            spool = self._get(sid)
            if spool.get("spool_weight") is None:
                raise ValueError("Leergewicht der Spule fehlt, bitte erst eintragen")
            net = max(0.0, round(gross - spool["spool_weight"], 1))
            diff = round((spool.get("remaining") or 0) - net, 1)
            spool["remaining"] = net
            self._log(spool, "gewogen", diff, note=f"{gross:.0f} g brutto")
            self._check_low(spool, diff + net)
            await self._commit()
        return spool

    # --- Buchungen ---------------------------------------------------------

    def _log(self, spool: dict[str, Any], kind: str, grams: float, **extra: Any) -> None:
        entry = {"ts": dt_util.now().isoformat(timespec="seconds"), "kind": kind, "grams": grams}
        entry.update({k: v for k, v in extra.items() if v is not None})
        hist = spool.setdefault("history", [])
        if kind == "druck" and hist and hist[-1].get("kind") == "druck" and hist[-1].get("job") == extra.get("job"):
            hist[-1]["grams"] = round(hist[-1]["grams"] + grams, 2)
            hist[-1]["ts"] = entry["ts"]
        else:
            hist.append(entry)
        del hist[:-MAX_HISTORY]

    def _deduct(self, spool: dict[str, Any], grams: float, kind: str, **extra: Any) -> None:
        before = spool.get("remaining") or 0
        spool["remaining"] = round(max(0.0, before - grams), 2)
        spool["last_used"] = dt_util.now().isoformat(timespec="seconds")
        self._log(spool, kind, round(grams, 2), **extra)
        self._check_low(spool, before)

    def _check_low(self, spool: dict[str, Any], before: float) -> None:
        thr = self.low_threshold
        if thr and before >= thr > (spool.get("remaining") or 0) and self.on_low:
            self.on_low(spool)

    @callback
    def track_usage(self, printer: str, slot: str, mm: float, job_id: str) -> None:
        """Verbrauch während eines Drucks (vom Tracker, viele kleine Schritte)."""
        job = self.job(job_id)
        if job is None:
            return
        spool = self.spool_at(location_key(printer, slot))
        use = next((u for u in job["usage"] if u["slot"] == slot and u.get("spool") == (spool or {}).get("id")), None)
        if use is None:
            use = {"slot": slot, "spool": spool["id"] if spool else None, "mm": 0.0, "grams": 0.0}
            job["usage"].append(use)
        use["mm"] = round(use["mm"] + mm, 1)
        if spool:
            g = grams_from_mm(mm, spool.get("diameter"), spool.get("density"))
            use["grams"] = round(use["grams"] + g, 2)
            self._deduct(spool, g, "druck", job=job_id, file=job.get("file"), printer=printer)
        else:
            use["grams"] = round(grams_from_mm(mm, DEFAULT_DIAMETER, DEFAULT_DENSITY) + use["grams"], 2)
        job["mm"] = round(job.get("mm", 0) + mm, 1)
        self.schedule_save()

    async def async_book_unassigned(self, job_id: str, slot: str, sid: str) -> dict[str, Any]:
        """Verbrauch ohne zugeordnete Spule nachträglich einer Spule zuschreiben."""
        async with self.lock:
            job = self.job(job_id)
            if job is None:
                raise KeyError(f"Druckauftrag {job_id} nicht gefunden")
            spool = self._get(sid)
            use = next((u for u in job["usage"] if u["slot"] == slot and u.get("spool") is None), None)
            if use is None:
                raise KeyError("Kein offener Verbrauch für diesen Slot")
            g = grams_from_mm(use["mm"], spool.get("diameter"), spool.get("density"))
            use["spool"] = sid
            use["grams"] = round(g, 2)
            self._deduct(spool, g, "druck", job=job_id, file=job.get("file"), printer=job.get("printer"))
            await self._commit()
        return job

    async def async_book_gcode(
        self, file: str | None, parts: list[dict[str, Any]], printer: str | None = None
    ) -> dict[str, Any]:
        """Verbrauch aus einer G-Code-Datei: parts = [{spool, grams}]."""
        async with self.lock:
            job = self._new_job(printer or "gcode", file, source="gcode")
            for part in parts:
                spool = self._get(part["spool"])
                g = float(part["grams"])
                if g <= 0:
                    continue
                job["usage"].append({"slot": part.get("slot") or "gcode", "spool": spool["id"], "mm": None, "grams": round(g, 2)})
                self._deduct(spool, g, "gcode", job=job["id"], file=file)
            job["end"] = job["start"]
            job["status"] = "gebucht"
            await self._commit()
        return job

    # --- Druckaufträge -----------------------------------------------------

    def _new_job(self, printer: str, file: str | None, source: str = "drucker") -> dict[str, Any]:
        job = {
            "id": uuid.uuid4().hex[:10],
            "printer": printer,
            "file": file,
            "source": source,
            "start": dt_util.now().isoformat(timespec="seconds"),
            "end": None,
            "status": "läuft",
            "mm": 0.0,
            "usage": [],
        }
        self.jobs.append(job)
        del self.jobs[:-MAX_JOBS]
        return job

    @callback
    def start_job(self, printer: str, file: str | None) -> dict[str, Any]:
        job = self._new_job(printer, file)
        self.schedule_save()
        return job

    @callback
    def finish_job(self, job_id: str, status: str) -> dict[str, Any] | None:
        job = self.job(job_id)
        if job is None:
            return None
        job["end"] = dt_util.now().isoformat(timespec="seconds")
        job["status"] = status
        self.schedule_save()
        return job

    @callback
    def reopen_job(self, job_id: str) -> None:
        job = self.job(job_id)
        if job and job.get("end"):
            job["end"] = None
            job["status"] = "läuft"
            self.schedule_save()

    def job(self, job_id: str | None) -> dict[str, Any] | None:
        if not job_id:
            return None
        for job in reversed(self.jobs):
            if job["id"] == job_id:
                return job
        return None

    # --- Abfragen ----------------------------------------------------------

    def _get(self, sid: str) -> dict[str, Any]:
        if sid not in self.spools:
            raise KeyError(f"Spule {sid} nicht gefunden")
        return self.spools[sid]

    def spool_at(self, location: str) -> dict[str, Any] | None:
        for spool in self.spools.values():
            if spool.get("location") == location:
                return spool
        return None

    def find(self, ref: str) -> str:
        """Spulen-ID, Etikett (FIL-0007), Herstellercode oder Entitäts-ID → ID."""
        ref = "".join(str(ref).split())
        if ref in self.spools:
            return ref
        up = ref.upper()
        if up.startswith(CODE_PREFIX):
            up = up[len(CODE_PREFIX):]
        if up.isdigit():
            sid = f"{int(up):04d}"
            if sid in self.spools:
                return sid
        for spool in self.spools.values():
            if spool.get("barcode") and spool["barcode"] == ref:
                return spool["id"]
        raise KeyError(f"Spule {ref} nicht gefunden")

    def active_spools(self) -> list[dict[str, Any]]:
        return [s for s in self.spools.values() if not s.get("archived")]
