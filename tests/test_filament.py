"""Tests der Filament-Integration."""
from __future__ import annotations

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.filament.const import DOMAIN
from custom_components.filament.store import grams_from_mm

K2 = "192.168.1.50"
LEN = "sensor.creality_k2_used_material_length"
STATUS = "sensor.creality_k2_print_status"
ACTIVE = "sensor.creality_k2_active_filament_slot"


def _printer(hass: HomeAssistant) -> None:
    """Einen K2 mit CFS wie von ha_creality_ws im Register anlegen."""
    src = MockConfigEntry(domain="ha_creality_ws", title="K2")
    src.add_to_hass(hass)
    dev = dr.async_get(hass).async_get_or_create(
        config_entry_id=src.entry_id, identifiers={("ha_creality_ws", K2)}, name="K2", manufacturer="Creality"
    )
    dr.async_get(hass).async_update_device(dev.id, name_by_user="Creality K2")
    reg = er.async_get(hass)

    def ent(key: str, object_id: str, tk: str) -> None:
        reg.async_get_or_create(
            "sensor", "ha_creality_ws", f"{K2}-{key}", suggested_object_id=object_id,
            device_id=dev.id, config_entry=src, translation_key=tk,
        )

    ent("print_status", "creality_k2_print_status", "print_status")
    ent("used_material_length", "creality_k2_used_material_length", "used_material_length")
    ent("active_filament_slot", "creality_k2_active_filament_slot", "active_filament_slot")
    for s in range(4):
        ent(f"cfs_box_1_slot_{s}_filament", f"creality_k2_cfs_box_1_slot_{s + 1}_filament", "cfs_slot_filament")
    ent("cfs_box_0_slot_0_filament", "creality_k2_cfs_box_0_slot_1_filament", "cfs_slot_filament")


async def _setup(hass: HomeAssistant, **opts) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, title="Filament", options={"low_threshold": 150, "auto_track": True, **opts})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _set(hass, entity_id, state, attrs=None):
    hass.states.async_set(entity_id, state, attrs)
    await hass.async_block_till_done()


async def _call(hass, service, **data):
    return await hass.services.async_call(DOMAIN, service, data, blocking=True, return_response=True)


def test_grams_from_mm():
    # 1 m PLA 1,75 mm ≈ 2,98 g
    assert round(grams_from_mm(1000, 1.75, 1.24), 2) == 2.98


async def test_spool_crud_and_find(hass: HomeAssistant):
    await _setup(hass)
    res = await _call(hass, "add_spool", material="petg", vendor="Creality", product="CR PETG", name="Schwarz", spool_weight=160)
    sp = res["spool"]
    assert sp["product"] == "CR PETG"
    assert sp["id"] == "0001" and sp["code"] == "FIL-0001"
    assert sp["material"] == "PETG" and sp["density"] == 1.27 and sp["remaining"] == 1000
    # Etikett, kurze Nummer und Herstellercode finden die Spule
    await _call(hass, "update_spool", spool="FIL-0001", barcode="4 0123 456")
    for ref in ("FIL-0001", "fil-0001", "1", "40123456"):
        r = await _call(hass, "update_spool", spool=ref, note="x")
        assert r["spool"]["id"] == "0001"
    with pytest.raises(ServiceValidationError):
        await _call(hass, "update_spool", spool="FIL-0099", note="x")

    await _call(hass, "weigh", spool="FIL-0001", gross=660)
    assert hass.data[DOMAIN].store.spools["0001"]["remaining"] == 500
    await _call(hass, "consume", spool="FIL-0001", grams=20)
    assert hass.data[DOMAIN].store.spools["0001"]["remaining"] == 480


async def test_weigh_from_scale(hass: HomeAssistant):
    hass.states.async_set("sensor.waage", "910")
    await _setup(hass, scale_entity="sensor.waage")
    await _call(hass, "add_spool", material="PLA", spool_weight=210)
    await _call(hass, "weigh", spool="0001")
    assert hass.data[DOMAIN].store.spools["0001"]["remaining"] == 700


async def test_tracker_books_per_active_slot(hass: HomeAssistant):
    _printer(hass)
    hass.states.async_set(LEN, "100.0")
    hass.states.async_set(STATUS, "completed", {"file": "/mnt/old.gcode"})
    await _setup(hass)
    rt = hass.data[DOMAIN]
    assert [p.key for p in rt.printers] == ["k2"]
    assert rt.printers[0].slots == ["box_1_slot_1", "box_1_slot_2", "box_1_slot_3", "box_1_slot_4", "extern"]

    black = (await _call(hass, "add_spool", material="PETG", name="Schwarz"))["spool"]
    white = (await _call(hass, "add_spool", material="PETG", name="Weiß"))["spool"]
    await _call(hass, "assign", spool=black["code"], printer="k2", slot="box_1_slot_1")
    await _call(hass, "assign", spool=white["code"], printer="K2", slot="box_1_slot_2")
    assert hass.states.get("sensor.filament_k2_slot_1").state == "1000"

    # Neuer Druck: Zähler beginnt wieder klein
    await _set(hass, STATUS, "printing", {"file": "/mnt/teil.gcode"})
    await _set(hass, ACTIVE, "box_1_slot_1")
    await _set(hass, LEN, "0.0")
    await _set(hass, LEN, "100.0")  # 1 m schwarz
    await _set(hass, ACTIVE, "unknown")  # Zwischendurch unbekannt: letzter Slot gilt
    await _set(hass, LEN, "200.0")  # noch 1 m schwarz
    await _set(hass, ACTIVE, "box_1_slot_2")
    await _set(hass, LEN, "500.0")  # 3 m weiß
    await _set(hass, LEN, "unavailable")  # Drucker kurz weg
    await _set(hass, LEN, "500.0")
    await _set(hass, STATUS, "completed", {"file": "/mnt/teil.gcode"})
    await hass.async_block_till_done()

    store = rt.store
    g1 = grams_from_mm(1000, 1.75, 1.27)
    assert store.spools[black["id"]]["remaining"] == pytest.approx(1000 - 2 * g1, abs=0.05)
    assert store.spools[white["id"]]["remaining"] == pytest.approx(1000 - 3 * g1, abs=0.05)
    job = store.jobs[-1]
    assert job["file"] == "teil.gcode" and job["status"] == "completed" and job["mm"] == 5000
    # Status springt nach Ende kurz zurück auf printing (passiert beim K2): kein neuer Auftrag
    await _set(hass, STATUS, "printing", {"file": "/mnt/teil.gcode"})
    await _set(hass, STATUS, "completed", {"file": "/mnt/teil.gcode"})
    await hass.async_block_till_done()
    assert store.jobs[-1]["id"] == job["id"]


async def test_unassigned_usage_and_gcode(hass: HomeAssistant):
    _printer(hass)
    hass.states.async_set(LEN, "0.0")
    await _setup(hass)
    rt = hass.data[DOMAIN]
    await _set(hass, STATUS, "printing", {"file": "/mnt/a.gcode"})
    await _set(hass, ACTIVE, "box_1_slot_3")
    await _set(hass, LEN, "1000.0")  # 10 m, Slot 3 ohne Spule
    await hass.async_block_till_done()
    job = rt.store.jobs[-1]
    assert job["usage"][0]["spool"] is None and job["usage"][0]["mm"] == 10000

    sp = (await _call(hass, "add_spool", material="PLA"))["spool"]
    await rt.store.async_book_unassigned(job["id"], "box_1_slot_3", sp["id"])
    assert rt.store.spools[sp["id"]]["remaining"] == pytest.approx(1000 - grams_from_mm(10000, 1.75, 1.24), abs=0.05)

    await rt.store.async_book_gcode("b.gcode", [{"spool": sp["id"], "grams": 12.5}])
    assert rt.store.jobs[-1]["source"] == "gcode"
    assert rt.store.spools[sp["id"]]["remaining"] == pytest.approx(1000 - grams_from_mm(10000, 1.75, 1.24) - 12.5, abs=0.05)


async def test_low_event(hass: HomeAssistant):
    await _setup(hass)
    events = []
    hass.bus.async_listen("filament_low", lambda e: events.append(e))
    await _call(hass, "add_spool", material="PLA", remaining=200)
    await _call(hass, "consume", spool="1", grams=40)
    await _call(hass, "consume", spool="1", grams=40)
    await hass.async_block_till_done()
    assert len(events) == 1 and events[0].data["code"] == "FIL-0001"
    assert hass.states.get("sensor.filament_spulen_fast_leer").state == "1"


async def test_assign_moves_previous_spool_to_shelf(hass: HomeAssistant):
    _printer(hass)
    await _setup(hass)
    a = (await _call(hass, "add_spool", material="PLA"))["spool"]
    b = (await _call(hass, "add_spool", material="PLA"))["spool"]
    await _call(hass, "assign", spool=a["id"], location="k2:extern")
    await _call(hass, "assign", spool=b["id"], location="k2:extern")
    store = hass.data[DOMAIN].store
    assert store.spools[a["id"]]["location"] == "regal"
    assert store.spools[b["id"]]["location"] == "k2:extern"
    with pytest.raises(ServiceValidationError):
        await _call(hass, "assign", spool=a["id"], location="k9:extern")


def test_catalog_file():
    import json
    from custom_components.filament.const import CATALOG_FILE

    cat = json.loads(CATALOG_FILE.read_text(encoding="utf-8"))
    assert "SpoolmanDB" in cat["source"]
    assert len(cat["vendors"]) > 50
    hyper = next(p for p in cat["vendors"]["Creality"] if p["n"] == "Hyper PLA")
    assert hyper["m"] == "PLA" and hyper["w"][0][1]  # Leerspulengewicht bekannt


async def test_preprinted_labels(hass: HomeAssistant):
    await _setup(hass)
    store = hass.data[DOMAIN].store
    await _call(hass, "add_spool", material="PLA")  # 0001 ohne Vordruck
    nums = await store.async_reserve_labels(24)
    assert nums[0] == 2 and nums[-1] == 25 and store.labels_upto == 25
    # Spule mit gescanntem Etikett aus der Mitte des Bogens
    res = await _call(hass, "add_spool", material="PETG", label="FIL-0010")
    assert res["spool"]["id"] == "0010" and res["spool"]["code"] == "FIL-0010"
    assert 10 not in store.free_labels() and len(store.free_labels()) == 23
    with pytest.raises(ServiceValidationError):
        await _call(hass, "add_spool", material="PETG", label="FIL-0010")
    with pytest.raises(ServiceValidationError):
        await _call(hass, "add_spool", material="PETG", label="4012345678901x")
    # ohne Etikett: neue Nummer hinter dem Vordruck
    res = await _call(hass, "add_spool", material="PLA")
    assert res["spool"]["id"] == "0026"
    # nächster Bogen schließt an
    assert (await store.async_reserve_labels(3)) == [27, 28, 29]


async def test_boxes_and_return_home(hass: HomeAssistant):
    _printer(hass)
    await _setup(hass, boxes=4, box_size=6)
    store = hass.data[DOMAIN].store
    a = (await _call(hass, "add_spool", material="PLA", location="box:2"))["spool"]
    b = (await _call(hass, "add_spool", material="PETG"))["spool"]
    assert a["location"] == "box:2" and a["home"] == "box:2"
    with pytest.raises(ServiceValidationError):
        await _call(hass, "assign", spool=b["id"], location="box:5")
    # mehrere Spulen in einer Box
    await _call(hass, "assign", spool=b["id"], location="box:2")
    assert store.spools[a["id"]]["location"] == "box:2"
    # in den Drucker und wieder raus: zurück in die Box
    await _call(hass, "assign", spool=a["id"], location="k2:extern")
    assert store.spools[a["id"]]["home"] == "box:2"
    await _call(hass, "assign", spool=b["id"], location="k2:extern")
    assert store.spools[a["id"]]["location"] == "box:2"
    await store.async_unassign_location("k2:extern")
    assert store.spools[b["id"]]["location"] == "box:2"
    # ins Regal: Box vergessen
    await _call(hass, "assign", spool=b["id"], location="regal")
    assert store.spools[b["id"]]["home"] is None
    attrs = hass.states.get("sensor.filament_bestand").attributes
    assert attrs["boxes"]["Box 2"] == 1


async def _settle(hass: HomeAssistant) -> None:
    from datetime import timedelta
    from pytest_homeassistant_custom_component.common import async_fire_time_changed
    from homeassistant.util import dt as dt_util

    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=2))
    await hass.async_block_till_done()


async def test_spool_changed_event(hass: HomeAssistant):
    _printer(hass)
    await _setup(hass, boxes=4, box_size=6)
    events = []
    hass.bus.async_listen(f"{DOMAIN}_spool_changed", lambda e: events.append(e.data))
    a = (await _call(hass, "add_spool", material="PLA", vendor="Sunlu", name="Gelb", color="#ffcc00", location="box:1"))["spool"]
    await _settle(hass)
    assert events[-1]["action"] == "added" and events[-1]["box"] == 1
    assert events[-1]["title"] == f"{a['code']} Sunlu PLA Gelb"
    n = len(events)
    # In den Drucker und zurück: Box bleibt, kein Ereignis
    await _call(hass, "assign", spool=a["id"], location="k2:extern")
    await _settle(hass)
    assert len(events) == n
    await _call(hass, "assign", spool=a["id"], location="box:3")
    await _settle(hass)
    assert events[-1]["action"] == "moved" and events[-1]["box"] == 3 and events[-1]["previous_box"] == 1
    await hass.data[DOMAIN].store.async_update(a["id"], {"archived": True})
    await _settle(hass)
    assert events[-1]["action"] == "archived" and events[-1]["box"] is None
    await hass.data[DOMAIN].store.async_remove(a["id"])
    await _settle(hass)
    assert events[-1]["action"] == "removed" and events[-1]["removed"]


async def test_photo(hass: HomeAssistant, hass_ws_client, hass_client_no_auth):
    import base64

    await _setup(hass)
    sp = (await _call(hass, "add_spool", material="PLA"))["spool"]
    jpeg = b"\xff\xd8\xff\xe0" + b"x" * 100 + b"\xff\xd9"
    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": "filament/photo", "spool": sp["id"], "data": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()})
    res = await ws.receive_json()
    assert res["success"], res
    token = res["result"]["spool"]["photo"]
    assert token
    client = await hass_client_no_auth()
    r = await client.get(f"/api/filament/foto/{sp['id']}/{token}.jpg")
    assert r.status == 200 and await r.read() == jpeg
    r = await client.get(f"/api/filament/foto/{sp['id']}/falsch.jpg")
    assert r.status == 404
    # kein JPEG
    await ws.send_json({"id": 2, "type": "filament/photo", "spool": sp["id"], "data": base64.b64encode(b"GIF89a").decode()})
    assert not (await ws.receive_json())["success"]
    # entfernen
    await ws.send_json({"id": 3, "type": "filament/photo", "spool": sp["id"], "data": None})
    res = await ws.receive_json()
    assert res["result"]["spool"]["photo"] is None
    r = await client.get(f"/api/filament/foto/{sp['id']}/{token}.jpg")
    assert r.status == 404


async def test_relabel_existing_spool(hass: HomeAssistant, hass_ws_client, hass_client_no_auth):
    import base64

    await _setup(hass)
    a = dict((await _call(hass, "add_spool", material="PLA"))["spool"])
    b = dict((await _call(hass, "add_spool", material="PETG"))["spool"])
    ws = await hass_ws_client(hass)
    jpeg = b"\xff\xd8\xff\xe0" + b"y" * 50 + b"\xff\xd9"
    await ws.send_json({"id": 1, "type": "filament/photo", "spool": a["id"], "data": base64.b64encode(jpeg).decode()})
    token = (await ws.receive_json())["result"]["spool"]["photo"]
    # vorgedrucktes Etikett FIL-0050 nachträglich vergeben, gleichzeitig Herstellercode
    await ws.send_json({"id": 2, "type": "filament/save", "spool": a["id"], "label": "FIL-0050", "barcode": "4006381333931"})
    res = await ws.receive_json()
    assert res["success"], res
    sp = res["result"]["spool"]
    assert sp["id"] == "0050" and sp["code"] == "FIL-0050" and sp["barcode"] == "4006381333931"
    store = hass.data[DOMAIN].store
    assert a["id"] not in store.spools and "0050" in store.spools
    client = await hass_client_no_auth()
    r = await client.get(f"/api/filament/foto/0050/{token}.jpg")
    assert r.status == 200 and await r.read() == jpeg
    # schon vergebenes Etikett wird abgelehnt
    await ws.send_json({"id": 3, "type": "filament/save", "spool": "0050", "label": b["code"]})
    assert not (await ws.receive_json())["success"]
    # neue Spulen bekommen danach Nummern hinter 50
    c = (await _call(hass, "add_spool", material="ABS"))["spool"]
    assert int(c["id"]) > 50


async def test_slot_unknown_at_start_goes_to_first_reported_slot(hass: HomeAssistant):
    _printer(hass)
    hass.states.async_set(LEN, "100.0")
    hass.states.async_set(ACTIVE, "unknown")
    hass.states.async_set(STATUS, "completed", {"file": "/mnt/old.gcode"})
    await _setup(hass)
    store = hass.data[DOMAIN].store
    blue = dict((await _call(hass, "add_spool", material="PLA", name="Blau"))["spool"])
    await _call(hass, "assign", spool=blue["code"], printer="k2", slot="box_1_slot_3")
    await _set(hass, STATUS, "printing", {"file": "/mnt/aachen.gcode"})
    await _set(hass, LEN, "0.0")
    await _set(hass, LEN, "30.0")  # 0,3 m, K2 meldet noch keinen Slot
    await _set(hass, ACTIVE, "box_1_slot_3")
    await _set(hass, LEN, "130.0")
    await _set(hass, STATUS, "completed", {"file": "/mnt/aachen.gcode"})
    await hass.async_block_till_done()
    job = store.jobs[-1]
    assert [u["slot"] for u in job["usage"]] == ["box_1_slot_3"]
    assert job["usage"][0]["mm"] == 1300 and job["mm"] == 1300
    # Ganzer Druck ohne Slotmeldung: wie bisher „Extern ohne Spule“ zum Zuordnen
    await _set(hass, ACTIVE, "unknown")
    await _set(hass, STATUS, "printing", {"file": "/mnt/b.gcode"})
    hass.data[DOMAIN].store.tracker["k2"]["slot"] = None
    await _set(hass, LEN, "0.0")
    await _set(hass, LEN, "50.0")
    await _set(hass, STATUS, "completed", {"file": "/mnt/b.gcode"})
    await hass.async_block_till_done()
    job = store.jobs[-1]
    assert job["file"] == "b.gcode" and [(u["slot"], u["spool"], u["mm"]) for u in job["usage"]] == [("extern", None, 500)]
