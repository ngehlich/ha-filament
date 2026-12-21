"""Spulenfotos: klein (≈256 px JPEG) unter /config/filament/fotos, ausgeliefert über einen Link mit Zufallsschlüssel."""
from __future__ import annotations

import base64
import secrets
from pathlib import Path

from aiohttp import web

from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant

from .const import DOMAIN

PHOTO_URL = "/api/filament/foto/{spool}/{token}.jpg"
MAX_BYTES = 400_000


def photo_dir(hass: HomeAssistant) -> Path:
    return Path(hass.config.path(DOMAIN, "fotos"))


def _file(hass: HomeAssistant, sid: str) -> Path:
    if not sid.isdigit():
        raise ValueError("Ungültige Spule")
    return photo_dir(hass) / f"{sid}.jpg"


def decode(data: str) -> bytes:
    """data:image/jpeg;base64,… oder reines Base64 → JPEG-Bytes (geprüft)."""
    if "," in data and data.startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        raw = base64.b64decode(data, validate=True)
    except ValueError as err:
        raise ValueError("Foto ist kein gültiges Bild") from err
    if len(raw) > MAX_BYTES:
        raise ValueError("Foto ist zu groß")
    if not raw.startswith(b"\xff\xd8"):
        raise ValueError("Foto muss ein JPEG sein")
    return raw


async def async_save(hass: HomeAssistant, sid: str, raw: bytes) -> str:
    path = _file(hass, sid)

    def write() -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(raw)
        tmp.replace(path)

    await hass.async_add_executor_job(write)
    return secrets.token_hex(12)


async def async_delete(hass: HomeAssistant, sid: str) -> None:
    path = _file(hass, sid)
    await hass.async_add_executor_job(lambda: path.unlink(missing_ok=True))


class PhotoView(HomeAssistantView):
    """Fotos ohne Anmeldung, aber nur mit dem geheimen Schlüssel der Spule (wie Kamera-Proxy-Token)."""

    url = PHOTO_URL
    name = "api:filament:foto"
    requires_auth = False

    async def get(self, request: web.Request, spool: str, token: str) -> web.StreamResponse:
        hass: HomeAssistant = request.app["hass"]
        rt = hass.data.get(DOMAIN)
        s = rt.store.spools.get(spool) if rt else None
        if not s or not s.get("photo") or not secrets.compare_digest(str(s["photo"]), token):
            return web.Response(status=404)
        path = _file(hass, spool)
        if not await hass.async_add_executor_job(path.is_file):
            return web.Response(status=404)
        return web.FileResponse(path, headers={"Cache-Control": "private, max-age=31536000, immutable"})


async def async_rename(hass: HomeAssistant, old: str, new: str) -> None:
    """Foto mitnehmen, wenn eine Spule ein anderes Etikett bekommt."""
    src, dst = _file(hass, old), _file(hass, new)

    def move() -> None:
        if src.exists():
            src.replace(dst)

    await hass.async_add_executor_job(move)
