"""Sensoren: Spule je Drucker-Slot, Lagerbestand, knappe Spulen, letzter Druck."""
from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import UnitOfMass
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN, SIGNAL_CHANGED
from .store import location_key
from .tracker import Printer, slot_label


def _spool_attrs(spool: dict[str, Any] | None) -> dict[str, Any]:
    if not spool:
        return {"spool": None}
    init = spool.get("initial_weight") or 0
    rem = spool.get("remaining") or 0
    return {
        "spool": spool["id"],
        "code": spool["code"],
        "material": spool.get("material"),
        "vendor": spool.get("vendor"),
        "product": spool.get("product"),
        "name": spool.get("name"),
        "color": spool.get("color"),
        "percent": round(rem / init * 100) if init else None,
    }


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, add: AddEntitiesCallback) -> None:
    rt = hass.data[DOMAIN]
    ents: list[SensorEntity] = [StockSensor(rt), LowSensor(rt)]
    for p in rt.printers:
        ents.append(LastJobSensor(rt, p))
        ents.extend(SlotSensor(rt, p, s) for s in p.slots)
    add(ents)


class _Base(SensorEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, rt) -> None:
        self.rt = rt
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, "filament")},
            name="Filament",
            manufacturer="ngehlich",
            entry_type=DeviceEntryType.SERVICE,
        )

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_CHANGED, self._changed))

    @callback
    def _changed(self) -> None:
        self.async_write_ha_state()


class SlotSensor(_Base):
    """Restmenge der Spule, die gerade in einem Slot steckt."""

    _attr_device_class = SensorDeviceClass.WEIGHT
    _attr_native_unit_of_measurement = UnitOfMass.GRAMS
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_suggested_display_precision = 0
    _attr_icon = "mdi:printer-3d-nozzle"

    def __init__(self, rt, printer: Printer, slot: str) -> None:
        super().__init__(rt)
        self.loc = location_key(printer.key, slot)
        self._attr_unique_id = f"slot_{printer.key}_{slot}"
        self._attr_name = f"{printer.name} {slot_label(slot)}"
        self.printer = printer

    @property
    def native_value(self) -> float | None:
        spool = self.rt.store.spool_at(self.loc)
        return spool.get("remaining") if spool else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        attrs = _spool_attrs(self.rt.store.spool_at(self.loc))
        attrs["printer"] = self.printer.key
        attrs["location"] = self.loc
        return attrs


class StockSensor(_Base):
    """Filament im Lager insgesamt (alle nicht archivierten Spulen)."""

    _attr_device_class = SensorDeviceClass.WEIGHT
    _attr_native_unit_of_measurement = UnitOfMass.GRAMS
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_suggested_display_precision = 0
    _attr_icon = "mdi:warehouse"
    _attr_unique_id = "stock"
    _attr_name = "Bestand"

    @property
    def native_value(self) -> float:
        return round(sum(s.get("remaining") or 0 for s in self.rt.store.active_spools()), 1)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        by_mat: dict[str, float] = {}
        for s in self.rt.store.active_spools():
            by_mat[s.get("material") or "?"] = round(by_mat.get(s.get("material") or "?", 0) + (s.get("remaining") or 0), 1)
        boxes = {f"Box {i}": 0 for i in range(1, self.rt.boxes + 1)}
        for s in self.rt.store.active_spools():
            loc = s.get("location") or ""
            if loc.startswith("box:") and f"Box {loc[4:]}" in boxes:
                boxes[f"Box {loc[4:]}"] += 1
        return {"spools": len(self.rt.store.active_spools()), "by_material": by_mat, "boxes": boxes}


class LowSensor(_Base):
    """Anzahl Spulen unter der Warnschwelle."""

    _attr_icon = "mdi:alert-circle-outline"
    _attr_unique_id = "low"
    _attr_name = "Spulen fast leer"
    _attr_native_unit_of_measurement = "Spulen"

    def _low(self) -> list[dict[str, Any]]:
        thr = self.rt.store.low_threshold
        return [s for s in self.rt.store.active_spools() if (s.get("remaining") or 0) < thr]

    @property
    def native_value(self) -> int:
        return len(self._low())

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {
            "threshold": self.rt.store.low_threshold,
            "spools": [
                {"code": s["code"], "material": s.get("material"), "name": s.get("name"), "color": s.get("color"), "remaining": s.get("remaining")}
                for s in self._low()
            ],
        }


class LastJobSensor(_Base):
    """Verbrauch des letzten bzw. laufenden Druckauftrags eines Druckers."""

    _attr_device_class = SensorDeviceClass.WEIGHT
    _attr_native_unit_of_measurement = UnitOfMass.GRAMS
    _attr_suggested_display_precision = 1
    _attr_icon = "mdi:printer-3d"

    def __init__(self, rt, printer: Printer) -> None:
        super().__init__(rt)
        self.printer = printer
        self._attr_unique_id = f"last_job_{printer.key}"
        self._attr_name = f"{printer.name} letzter Druck"

    def _job(self) -> dict[str, Any] | None:
        for job in reversed(self.rt.store.jobs):
            if job.get("printer") == self.printer.key:
                return job
        return None

    @property
    def native_value(self) -> float | None:
        job = self._job()
        return round(sum(u.get("grams") or 0 for u in job["usage"]), 1) if job else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        job = self._job()
        if not job:
            return {}
        return {
            "file": job.get("file"),
            "status": job.get("status"),
            "start": job.get("start"),
            "end": job.get("end"),
            "length_m": round((job.get("mm") or 0) / 1000, 2),
            "unassigned": [u["slot"] for u in job["usage"] if not u.get("spool")],
        }
