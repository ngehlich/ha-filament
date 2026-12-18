"""Einrichtung und Optionen der Filament-Integration."""
from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlow,
)
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import CONF_AUTO, CONF_BOX_SIZE, CONF_BOXES, CONF_LOW, CONF_SCALE, DEFAULT_BOX_SIZE, DEFAULT_BOXES, DEFAULT_LOW, DOMAIN


def _schema(opts: dict[str, Any]) -> vol.Schema:
    scale = opts.get(CONF_SCALE)
    return vol.Schema(
        {
            vol.Optional(CONF_SCALE, description={"suggested_value": scale}): selector.EntitySelector(
                selector.EntitySelectorConfig(domain=["sensor", "number", "input_number"])
            ),
            vol.Required(CONF_LOW, default=opts.get(CONF_LOW, DEFAULT_LOW)): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=1000, step=10, unit_of_measurement="g", mode="box")
            ),
            vol.Required(CONF_AUTO, default=opts.get(CONF_AUTO, True)): selector.BooleanSelector(),
            vol.Required(CONF_BOXES, default=opts.get(CONF_BOXES, DEFAULT_BOXES)): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=20, step=1, mode="box")
            ),
            vol.Required(CONF_BOX_SIZE, default=opts.get(CONF_BOX_SIZE, DEFAULT_BOX_SIZE)): selector.NumberSelector(
                selector.NumberSelectorConfig(min=1, max=30, step=1, mode="box")
            ),
        }
    )


class FilamentConfigFlow(ConfigFlow, domain=DOMAIN):
    """Legt den einzigen Eintrag an."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")
        if user_input is None:
            return self.async_show_form(step_id="user", data_schema=_schema({}))
        return self.async_create_entry(title="Filament", data={}, options=user_input)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return FilamentOptionsFlow()


class FilamentOptionsFlow(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        return self.async_show_form(step_id="init", data_schema=_schema(dict(self.config_entry.options)))
