"""Filament: Spulenlager und Filamentverbrauch für 3D-Drucker in Home Assistant.

Spulen bekommen ein Etikett mit Barcode (FIL-0001 …). Der Verbrauch wird live aus
den Druckern (ha_creality_ws) gebucht oder aus einer G-Code-Datei übernommen.
Daten liegen in /config/.storage/filament (Teil jeder HA-Sicherung).
"""
from __future__ import annotations

import logging
from typing import Any

import voluptuous as vol

from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN, Platform
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .const import (
    CATALOG_FILE,
    CATALOG_URL,
    CONF_AUTO,
    CONF_LOW,
    CONF_SCALE,
    DEFAULT_LOW,
    DOMAIN,
    PANEL_FILE,
    PANEL_URL,
    REGISTERED,
    SCANNER_DIR,
    SCANNER_URL,
    BOX_PREFIX,
    CONF_BOX_SIZE,
    CONF_BOXES,
    DEFAULT_BOX_SIZE,
    DEFAULT_BOXES,
    SHELF,
    SIGNAL_CHANGED,
    STATIC_URL,
    VERSION,
)
from . import photos
from .store import FilamentStore, location_key
from .tracker import Printer, Tracker, discover, slot_label

_LOGGER = logging.getLogger(__name__)

PLATFORMS = [Platform.SENSOR]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

_num = vol.Any(None, "", vol.All(vol.Coerce(float), vol.Range(min=0)))
_text = vol.Any(None, vol.All(cv.string, vol.Length(max=500)))

FIELDS = {
    vol.Optional("material"): _text,
    vol.Optional("vendor"): _text,
    vol.Optional("product"): _text,
    vol.Optional("name"): _text,
    vol.Optional("color"): _text,
    vol.Optional("note"): _text,
    vol.Optional("barcode"): _text,
    vol.Optional("purchased"): _text,
    vol.Optional("diameter"): _num,
    vol.Optional("density"): _num,
    vol.Optional("initial_weight"): _num,
    vol.Optional("spool_weight"): _num,
    vol.Optional("remaining"): _num,
    vol.Optional("price"): _num,
    vol.Optional("archived"): cv.boolean,
}


class Runtime:
    """Laufzeitdaten des Eintrags."""

    def __init__(self, store: FilamentStore, printers: list[Printer], options: dict[str, Any]) -> None:
        self.store = store
        self.printers = printers
        self.options = options
        self.tracker: Tracker | None = None

    def printer(self, key: str) -> Printer | None:
        return next((p for p in self.printers if p.key == key), None)

    @property
    def boxes(self) -> int:
        return int(self.options.get(CONF_BOXES, DEFAULT_BOXES) or 0)

    def location_ok(self, loc: str) -> bool:
        if loc == SHELF:
            return True
        if loc.startswith(BOX_PREFIX):
            num = loc[len(BOX_PREFIX):]
            return num.isdigit() and 1 <= int(num) <= self.boxes
        key, _, slot = loc.partition(":")
        p = self.printer(key)
        return bool(p and slot in p.slots)


def _rt(hass: HomeAssistant) -> Runtime:
    rt: Runtime | None = hass.data.get(DOMAIN)
    if rt is None:
        raise ServiceValidationError("Filament ist nicht eingerichtet")
    return rt


def _resolve(rt: Runtime, ref: str) -> str:
    try:
        return rt.store.find(ref)
    except KeyError as err:
        raise ServiceValidationError(str(err)) from err


def _location(rt: Runtime, printer: str | None, slot: str | None, location: str | None) -> str:
    if location:
        loc = location
    elif printer:
        p = rt.printer(printer) or next((x for x in rt.printers if x.name.lower() == printer.lower()), None)
        if p is None:
            raise ServiceValidationError(f"Drucker {printer} unbekannt")
        loc = location_key(p.key, slot or "extern")
    else:
        loc = SHELF
    if not rt.location_ok(loc):
        raise ServiceValidationError(f"Ort {loc} unbekannt")
    return loc


def read_scale(hass: HomeAssistant, rt: Runtime) -> float:
    ent = rt.options.get(CONF_SCALE)
    if not ent:
        raise ValueError("Keine Waage eingestellt (Integration → Konfigurieren)")
    st = hass.states.get(ent)
    if st is None or st.state in (STATE_UNAVAILABLE, STATE_UNKNOWN):
        raise ValueError("Waage liefert gerade keinen Wert")
    try:
        return float(st.state)
    except ValueError as err:
        raise ValueError("Waage liefert keine Zahl") from err


def _printers_payload(rt: Runtime) -> list[dict[str, Any]]:
    out = []
    for p in rt.printers:
        d = p.as_dict()
        d["slots"] = [{"key": s, "label": slot_label(s), "location": location_key(p.key, s)} for s in p.slots]
        out.append(d)
    return out


async def async_setup(hass: HomeAssistant, config: dict[str, Any]) -> bool:
    """Aktionen registrieren (einmalig)."""

    async def add_spool(call: ServiceCall) -> ServiceResponse:
        rt = _rt(hass)
        data = dict(call.data)
        loc = data.pop("location", None)
        label = data.pop("label", None)
        try:
            spool = await rt.store.async_add(data, label)
        except ValueError as err:
            raise ServiceValidationError(str(err)) from err
        if loc:
            spool = await rt.store.async_assign(spool["id"], _location(rt, None, None, loc))
        return {"spool": spool}

    async def update_spool(call: ServiceCall) -> ServiceResponse:
        rt = _rt(hass)
        data = dict(call.data)
        sid = _resolve(rt, data.pop("spool"))
        try:
            return {"spool": await rt.store.async_update(sid, data)}
        except ValueError as err:
            raise ServiceValidationError(str(err)) from err

    async def remove_spool(call: ServiceCall) -> None:
        rt = _rt(hass)
        await rt.store.async_remove(_resolve(rt, call.data["spool"]))

    async def assign(call: ServiceCall) -> ServiceResponse:
        rt = _rt(hass)
        sid = _resolve(rt, call.data["spool"])
        loc = _location(rt, call.data.get("printer"), call.data.get("slot"), call.data.get("location"))
        return {"spool": await rt.store.async_assign(sid, loc)}

    async def consume(call: ServiceCall) -> ServiceResponse:
        rt = _rt(hass)
        sid = _resolve(rt, call.data["spool"])
        grams = call.data.get("grams")
        if grams is None:
            if call.data.get("length_mm") is None:
                raise ServiceValidationError("grams oder length_mm angeben")
            from .store import grams_from_mm

            sp = rt.store.spools[sid]
            grams = grams_from_mm(call.data["length_mm"], sp.get("diameter"), sp.get("density"))
        spool = await rt.store.async_consume(sid, grams, "manuell", note=call.data.get("note"))
        return {"spool": spool}

    async def weigh(call: ServiceCall) -> ServiceResponse:
        rt = _rt(hass)
        sid = _resolve(rt, call.data["spool"])
        try:
            gross = call.data.get("gross")
            if gross is None:
                gross = read_scale(hass, rt)
            return {"spool": await rt.store.async_set_weight(sid, gross)}
        except ValueError as err:
            raise ServiceValidationError(str(err)) from err

    async def list_all(call: ServiceCall) -> ServiceResponse:
        rt = _rt(hass)
        spools = list(rt.store.spools.values())
        if not call.data.get("include_archived"):
            spools = [s for s in spools if not s.get("archived")]
        return {"spools": [{k: v for k, v in s.items() if k != "history"} for s in spools]}

    ref = {vol.Required("spool"): cv.string}
    opt = SupportsResponse.OPTIONAL
    reg = hass.services.async_register
    reg(DOMAIN, "add_spool", add_spool, vol.Schema({**FIELDS, vol.Optional("location"): cv.string, vol.Optional("label"): cv.string}), supports_response=opt)
    reg(DOMAIN, "update_spool", update_spool, vol.Schema({**ref, **FIELDS}), supports_response=opt)
    reg(DOMAIN, "remove_spool", remove_spool, vol.Schema(ref))
    reg(
        DOMAIN,
        "assign",
        assign,
        vol.Schema(
            {
                **ref,
                vol.Optional("printer"): cv.string,
                vol.Optional("slot"): cv.string,
                vol.Optional("location"): cv.string,
            }
        ),
        supports_response=opt,
    )
    reg(
        DOMAIN,
        "consume",
        consume,
        vol.Schema(
            {
                **ref,
                vol.Exclusive("grams", "amount"): vol.All(vol.Coerce(float), vol.Range(min=0)),
                vol.Exclusive("length_mm", "amount"): vol.All(vol.Coerce(float), vol.Range(min=0)),
                vol.Optional("note"): cv.string,
            }
        ),
        supports_response=opt,
    )
    reg(
        DOMAIN,
        "weigh",
        weigh,
        vol.Schema({**ref, vol.Optional("gross"): vol.All(vol.Coerce(float), vol.Range(min=0))}),
        supports_response=opt,
    )
    reg(
        DOMAIN,
        "list",
        list_all,
        vol.Schema({vol.Optional("include_archived", default=False): cv.boolean}),
        supports_response=SupportsResponse.ONLY,
    )
    return True


# --- Websocket für die Seitenleisten-App -----------------------------------


def _ws_rt(hass: HomeAssistant, connection, msg) -> Runtime | None:
    rt = hass.data.get(DOMAIN)
    if rt is None:
        connection.send_error(msg["id"], "not_loaded", "Filament ist nicht eingerichtet")
    return rt


def _ws_handler(schema: dict, func):
    """Websocket-Befehl mit einheitlicher Fehlerbehandlung."""

    @websocket_api.websocket_command(schema)
    @websocket_api.async_response
    async def handler(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg) -> None:
        if (rt := _ws_rt(hass, connection, msg)) is None:
            return
        try:
            result = await func(hass, rt, msg)
        except (KeyError, ValueError) as err:
            connection.send_error(msg["id"], "invalid", str(err).strip("'\""))
            return
        connection.send_result(msg["id"], result)

    return handler


async def _data(hass, rt: Runtime, msg) -> dict[str, Any]:
    scale = rt.options.get(CONF_SCALE)
    return {
        "spools": list(rt.store.spools.values()),
        "printers": _printers_payload(rt),
        "jobs": rt.store.jobs[-100:],
        "options": {
            "scale": scale,
            "low": rt.options.get(CONF_LOW, DEFAULT_LOW),
            "auto": rt.options.get(CONF_AUTO, True),
            "boxes": rt.boxes,
            "box_size": int(rt.options.get(CONF_BOX_SIZE, DEFAULT_BOX_SIZE) or DEFAULT_BOX_SIZE),
        },
        "next_id": rt.store.next_id,
        "labels_upto": rt.store.labels_upto,
        "free_labels": rt.store.free_labels(),
        "version": VERSION,
    }


async def _reserve_labels(hass, rt: Runtime, msg) -> dict[str, Any]:
    return {"labels": await rt.store.async_reserve_labels(msg["count"])}


async def _save(hass, rt: Runtime, msg) -> dict[str, Any]:
    data = {k: v for k, v in msg.items() if k not in ("type", "id", "spool", "location", "label")}
    if msg.get("spool"):
        sid = msg["spool"]
        if msg.get("label"):
            old_code = rt.store._get(sid)["code"]
            spool = await rt.store.async_relabel(sid, msg["label"])
            if spool["id"] != sid:
                await photos.async_rename(hass, sid, spool["id"])
                _LOGGER.info("Spule %s hat jetzt Etikett %s", old_code, spool["code"])
            sid = spool["id"]
        spool = await rt.store.async_update(sid, data)
    else:
        spool = await rt.store.async_add(data, msg.get("label"))
    if msg.get("location"):
        if not rt.location_ok(msg["location"]):
            raise ValueError("Ort unbekannt")
        spool = await rt.store.async_assign(spool["id"], msg["location"])
    return {"spool": spool}


async def _remove(hass, rt: Runtime, msg) -> dict[str, Any]:
    await rt.store.async_remove(msg["spool"])
    await photos.async_delete(hass, msg["spool"])
    return {}


async def _photo(hass, rt: Runtime, msg) -> dict[str, Any]:
    """Foto setzen (JPEG als Data-URL) oder mit data=None entfernen."""
    sid = msg["spool"]
    rt.store._get(sid)  # gibt es die Spule?
    if msg.get("data"):
        raw = photos.decode(msg["data"])
        token = await photos.async_save(hass, sid, raw)
    else:
        await photos.async_delete(hass, sid)
        token = None
    return {"spool": await rt.store.async_set_photo(sid, token)}


async def _assign(hass, rt: Runtime, msg) -> dict[str, Any]:
    if not rt.location_ok(msg["location"]):
        raise ValueError("Ort unbekannt")
    if msg.get("spool"):
        return {"spool": await rt.store.async_assign(rt.store.find(msg["spool"]), msg["location"])}
    await rt.store.async_unassign_location(msg["location"])
    return {}


async def _consume(hass, rt: Runtime, msg) -> dict[str, Any]:
    return {"spool": await rt.store.async_consume(msg["spool"], msg["grams"], "manuell", note=msg.get("note"))}


async def _weigh(hass, rt: Runtime, msg) -> dict[str, Any]:
    gross = msg.get("gross")
    if gross is None:
        gross = read_scale(hass, rt)
    return {"spool": await rt.store.async_set_weight(msg["spool"], gross)}


async def _book_unassigned(hass, rt: Runtime, msg) -> dict[str, Any]:
    return {"job": await rt.store.async_book_unassigned(msg["job"], msg["slot"], msg["spool"])}


async def _book_gcode(hass, rt: Runtime, msg) -> dict[str, Any]:
    return {"job": await rt.store.async_book_gcode(msg.get("file"), msg["parts"], msg.get("printer"))}


@websocket_api.websocket_command({vol.Required("type"): "filament/log", vol.Required("message"): cv.string})
@callback
def ws_log(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg) -> None:
    """Diagnose aus dem Panel ins HA-Protokoll (z. B. wenn die App beim Speichern neu lädt)."""
    _LOGGER.warning("Panel: %s", msg["message"][:500])
    connection.send_result(msg["id"])


_SPOOL = {vol.Required("spool"): cv.string}
WS_COMMANDS = [
    _ws_handler({vol.Required("type"): "filament/data"}, _data),
    _ws_handler(
        {
            vol.Required("type"): "filament/save",
            vol.Optional("spool"): cv.string,
            vol.Optional("location"): cv.string,
            vol.Optional("label"): vol.Any(None, cv.string),
            **FIELDS,
        },
        _save,
    ),
    _ws_handler(
        {vol.Required("type"): "filament/reserve_labels", vol.Required("count"): vol.All(vol.Coerce(int), vol.Range(min=1, max=240))},
        _reserve_labels,
    ),
    _ws_handler({vol.Required("type"): "filament/remove", **_SPOOL}, _remove),
    _ws_handler(
        {vol.Required("type"): "filament/photo", **_SPOOL, vol.Optional("data"): vol.Any(None, cv.string)},
        _photo,
    ),
    _ws_handler(
        {vol.Required("type"): "filament/assign", vol.Optional("spool"): vol.Any(None, cv.string), vol.Required("location"): cv.string},
        _assign,
    ),
    _ws_handler(
        {
            vol.Required("type"): "filament/consume",
            **_SPOOL,
            vol.Required("grams"): vol.All(vol.Coerce(float), vol.Range(min=0, max=10000)),
            vol.Optional("note"): vol.Any(None, cv.string),
        },
        _consume,
    ),
    _ws_handler(
        {vol.Required("type"): "filament/weigh", **_SPOOL, vol.Optional("gross"): vol.Any(None, vol.Coerce(float))},
        _weigh,
    ),
    _ws_handler(
        {
            vol.Required("type"): "filament/book_unassigned",
            vol.Required("job"): cv.string,
            vol.Required("slot"): cv.string,
            **_SPOOL,
        },
        _book_unassigned,
    ),
    _ws_handler(
        {
            vol.Required("type"): "filament/book_gcode",
            vol.Optional("file"): vol.Any(None, cv.string),
            vol.Optional("printer"): vol.Any(None, cv.string),
            vol.Required("parts"): [
                {
                    vol.Required("spool"): cv.string,
                    vol.Required("grams"): vol.All(vol.Coerce(float), vol.Range(min=0, max=10000)),
                    vol.Optional("slot"): vol.Any(None, cv.string),
                }
            ],
        },
        _book_gcode,
    ),
]


@websocket_api.websocket_command({vol.Required("type"): "filament/subscribe"})
@callback
def ws_subscribe(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg) -> None:
    @callback
    def forward() -> None:
        connection.send_message(websocket_api.event_message(msg["id"], {}))

    connection.subscriptions[msg["id"]] = async_dispatcher_connect(hass, SIGNAL_CHANGED, forward)
    connection.send_result(msg["id"])


# --- Einrichtung ------------------------------------------------------------


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    store = FilamentStore(hass)
    await store.async_load()
    options = dict(entry.options)
    store.low_threshold = float(options.get(CONF_LOW, DEFAULT_LOW) or 0)
    store.auto_track = bool(options.get(CONF_AUTO, True))

    @callback
    def _low(spool: dict[str, Any]) -> None:
        hass.bus.async_fire(
            f"{DOMAIN}_low",
            {
                "spool": spool["id"],
                "code": spool["code"],
                "material": spool.get("material"),
                "vendor": spool.get("vendor"),
                "name": spool.get("name"),
                "color": spool.get("color"),
                "remaining": spool.get("remaining"),
                "location": spool.get("location"),
            },
        )

    store.on_low = _low

    @callback
    def _changed(data: dict[str, Any]) -> None:
        hass.bus.async_fire(f"{DOMAIN}_spool_changed", data)

    store.on_spool_changed = _changed
    rt = Runtime(store, discover(hass), options)
    hass.data[DOMAIN] = rt

    if not hass.data.get(REGISTERED):
        await hass.http.async_register_static_paths(
            [
                StaticPathConfig(STATIC_URL, str(PANEL_FILE), False),
                StaticPathConfig(SCANNER_URL, str(SCANNER_DIR), True),
                StaticPathConfig(CATALOG_URL, str(CATALOG_FILE), True),
            ]
        )
        hass.http.register_view(photos.PhotoView())
        for cmd in (*WS_COMMANDS, ws_subscribe, ws_log):
            websocket_api.async_register_command(hass, cmd)
        hass.data[REGISTERED] = True

    await panel_custom.async_register_panel(
        hass,
        webcomponent_name=f"filament-panel-{VERSION.replace('.', '-')}",
        frontend_url_path=PANEL_URL,
        module_url=f"{STATIC_URL}?v={VERSION}",
        sidebar_title="Filament",
        sidebar_icon="mdi:printer-3d-nozzle",
        embed_iframe=False,
        require_admin=False,
        config={"version": VERSION},
    )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    rt.tracker = Tracker(hass, store, rt.printers)
    rt.tracker.start()
    entry.async_on_unload(entry.add_update_listener(_reload))
    _LOGGER.debug("Filament geladen: %s Spulen, Drucker %s", len(store.spools), [p.key for p in rt.printers])
    return True


async def _reload(hass: HomeAssistant, entry: ConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if ok:
        rt: Runtime = hass.data.pop(DOMAIN)
        if rt.tracker:
            rt.tracker.stop()
        await rt.store.async_flush()
        frontend.async_remove_panel(hass, PANEL_URL)
    return ok
