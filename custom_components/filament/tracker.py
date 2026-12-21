"""Verbrauch live aus den Druckern lesen (ha_creality_ws: Creality K1/K2 u. a.).

Der Drucker meldet je Auftrag die bisher verbrauchte Filamentlänge (cm). Jeder
Zuwachs wird sofort der Spule im gerade aktiven Slot abgezogen; dadurch stimmen
auch Mehrfarbdrucke mit dem CFS. Sinkt der Zähler, hat ein neuer Auftrag begonnen.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import logging
import re
from typing import Any

from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import Event, EventStateChangedData, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import slugify

from .const import DOMAIN, FINISHED
from .store import FilamentStore

_LOGGER = logging.getLogger(__name__)

SOURCE = "ha_creality_ws"
EXTERN = "extern"
_CFS_UID = re.compile(r"cfs_box_(\d+)_slot_(\d+)_filament$")
_ACTIVE = re.compile(r"box_(\d+)_slot_(\d+)")
# Größter plausibler Zuwachs zwischen zwei Meldungen (cm); alles darüber ist ein Zählerfehler.
MAX_STEP_CM = 5000


@dataclass
class Printer:
    key: str
    name: str
    status: str | None = None
    length: str | None = None
    active: str | None = None
    slots: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {"key": self.key, "name": self.name, "slots": self.slots, "status": self.status}


def slot_label(slot: str) -> str:
    if slot == EXTERN:
        return "Extern"
    m = _ACTIVE.fullmatch(slot)
    if m:
        box, s = m.groups()
        return f"CFS {box} · Slot {s}" if box != "1" else f"Slot {s}"
    return slot


def discover(hass: HomeAssistant) -> list[Printer]:
    """Alle Drucker der Creality-Integration mit ihren Slots."""
    ent_reg = er.async_get(hass)
    dev_reg = dr.async_get(hass)
    printers: dict[str, Printer] = {}
    for ent in ent_reg.entities.values():
        if ent.platform != SOURCE or not ent.device_id or ent.disabled_by:
            continue
        dev = dev_reg.async_get(ent.device_id)
        if dev is None:
            continue
        name = dev.name_by_user or dev.name or "Drucker"
        short = name.replace("Creality", "").strip() or name
        p = printers.get(dev.id)
        if p is None:
            p = printers[dev.id] = Printer(key=slugify(short), name=short)
        tk = ent.translation_key or ""
        uid = ent.unique_id or ""
        if tk == "print_status" or uid.endswith("-print_status"):
            p.status = ent.entity_id
        elif tk == "used_material_length" or uid.endswith("-used_material_length"):
            p.length = ent.entity_id
        elif tk == "active_filament_slot" or uid.endswith("-active_filament_slot"):
            p.active = ent.entity_id
        elif m := _CFS_UID.search(uid):
            box, slot = int(m.group(1)), int(m.group(2))
            if box >= 1:  # Box 0 ist die externe Spule
                p.slots.append(f"box_{box}_slot_{slot + 1}")
    out = []
    for p in printers.values():
        if not p.length:
            continue
        p.slots = sorted(set(p.slots)) + [EXTERN]
        out.append(p)
    return sorted(out, key=lambda p: p.key)


def _float(state: Any) -> float | None:
    if state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN, ""):
        return None
    try:
        return float(state.state)
    except ValueError:
        return None


def normalize_slot(value: str | None, printer: Printer) -> str | None:
    if not value or value in (STATE_UNAVAILABLE, STATE_UNKNOWN):
        return None
    m = _ACTIVE.search(value)
    if m:
        box = m.group(1)
        if box == "0":
            return EXTERN
        key = f"box_{box}_slot_{m.group(2)}"
        return key if key in printer.slots else None
    if "ext" in value.lower():
        return EXTERN
    return None


class Tracker:
    """Hört auf die Drucker-Entitäten und bucht den Verbrauch."""

    def __init__(self, hass: HomeAssistant, store: FilamentStore, printers: list[Printer]) -> None:
        self.hass = hass
        self.store = store
        self.printers = {p.key: p for p in printers}
        self._unsubs: list[Any] = []

    def _state(self, key: str) -> dict[str, Any]:
        return self.store.tracker.setdefault(key, {"last_cm": None, "job": None, "slot": None, "file": None})

    @callback
    def start(self) -> None:
        for p in self.printers.values():
            st = self._state(p.key)
            # Beim Start nur den aktuellen Zähler übernehmen, wenn noch keiner bekannt ist.
            if st["last_cm"] is None:
                st["last_cm"] = _float(self.hass.states.get(p.length))
            ids = [e for e in (p.length, p.status, p.active) if e]
            self._unsubs.append(
                async_track_state_change_event(self.hass, ids, self._make_handler(p))
            )
        self.store.schedule_save()

    @callback
    def stop(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs.clear()

    def _make_handler(self, p: Printer):
        @callback
        def handle(event: Event[EventStateChangedData]) -> None:
            ent = event.data["entity_id"]
            new = event.data["new_state"]
            if ent == p.length:
                self._on_length(p, _float(new))
            elif ent == p.active:
                slot = normalize_slot(new.state if new else None, p)
                if slot:
                    self._state(p.key)["slot"] = slot
                    self._flush_pending(p, slot)
            elif ent == p.status:
                self._on_status(p, new)

        return handle

    def _file(self, p: Printer) -> str | None:
        st = self.hass.states.get(p.status) if p.status else None
        f = st.attributes.get("file") if st else None
        return f.rsplit("/", 1)[-1] if f else None

    def _current_slot(self, p: Printer) -> str | None:
        """Aktiver Slot; None, solange ein Drucker mit CFS noch keinen meldet."""
        if not p.active:
            return EXTERN
        # Der Slot wird über die Ereignisse in Reihenfolge mitgeschrieben; nur ohne
        # bisherigen Wert (z. B. direkt nach Auftragsbeginn) den aktuellen Zustand lesen.
        st = self._state(p.key)
        if not st.get("slot"):
            cur = self.hass.states.get(p.active)
            st["slot"] = normalize_slot(cur.state if cur else None, p)
        if st.get("slot"):
            return st["slot"]
        # Mit CFS meldet der K2 den Slot zu Druckbeginn oft erst Minuten später („unbekannt“).
        # Dann den Verbrauch zurückhalten und dem ersten gemeldeten Slot zuschreiben, statt „Extern“.
        return None if len(p.slots) > 1 else EXTERN

    @callback
    def _flush_pending(self, p: Printer, slot: str) -> None:
        st = self._state(p.key)
        mm = st.get("pending_mm") or 0
        st["pending_mm"] = 0
        job = self.store.job(st.get("job"))
        if mm > 0 and job is not None and self.store.auto_track:
            self.store.track_usage(p.key, slot, mm, job["id"])

    @callback
    def _on_length(self, p: Printer, cm: float | None) -> None:
        if cm is None:
            return  # Drucker aus/weg: alten Stand behalten
        st = self._state(p.key)
        last = st["last_cm"]
        st["last_cm"] = cm
        if last is None:
            self.store.schedule_save()
            return
        if cm < last - 0.05:
            # Zähler zurückgesetzt → neuer Auftrag
            self._begin(p, st)
            delta = cm
        else:
            delta = cm - last
        if delta <= 0:
            return
        if delta > MAX_STEP_CM:
            _LOGGER.warning("%s: unplausibler Sprung %.0f cm ignoriert", p.name, delta)
            self.store.schedule_save()
            return
        job = self.store.job(st.get("job"))
        if job is None or (job.get("end") and st.get("file") != self._file(p)):
            self._begin(p, st)
        if not self.store.auto_track:
            self.store.schedule_save()
            return
        slot = self._current_slot(p)
        if slot is None:
            st["pending_mm"] = round((st.get("pending_mm") or 0) + delta * 10, 1)
            self.store.schedule_save()
            return
        self._flush_pending(p, slot)
        self.store.track_usage(p.key, slot, delta * 10, st["job"])

    @callback
    def _begin(self, p: Printer, st: dict[str, Any]) -> None:
        if st.get("pending_mm"):
            self._flush_pending(p, EXTERN)
        file = self._file(p)
        job = self.store.start_job(p.key, file)
        st["job"] = job["id"]
        st["file"] = file
        st["slot"] = None

    @callback
    def _on_status(self, p: Printer, new: Any) -> None:
        if new is None:
            return
        st = self._state(p.key)
        job = self.store.job(st.get("job"))
        if new.state == "printing":
            file = self._file(p)
            if job is None or (job.get("end") and file != st.get("file")):
                # Neuer Auftrag; Zähler beginnt bei 0
                self._begin(p, st)
                cur = _float(self.hass.states.get(p.length))
                if cur is not None and cur < (st.get("last_cm") or 0):
                    st["last_cm"] = cur
            elif job.get("end"):
                self.store.reopen_job(job["id"])
        elif new.state in FINISHED and job and not job.get("end"):
            if st.get("pending_mm"):
                # Kein Slot gemeldet: wie bisher als „ohne Spule“ zum Zuordnen
                self._flush_pending(p, EXTERN)
            done = self.store.finish_job(job["id"], new.state)
            if done:
                self.hass.bus.async_fire(f"{DOMAIN}_job_finished", _job_event(done, p))


def _job_event(job: dict[str, Any], p: Printer) -> dict[str, Any]:
    return {
        "printer": p.key,
        "printer_name": p.name,
        "file": job.get("file"),
        "status": job.get("status"),
        "grams": round(sum(u.get("grams") or 0 for u in job["usage"]), 1),
        "unassigned": [u["slot"] for u in job["usage"] if not u.get("spool")],
        "usage": job["usage"],
    }
