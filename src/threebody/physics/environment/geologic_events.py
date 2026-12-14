"""Budget prescribed geologic events against finite, versioned reservoirs."""

from __future__ import annotations

import json
import math
from functools import lru_cache
from importlib.resources import files
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from threebody.common.json import sha256_json


@lru_cache(maxsize=1)
def geology_types():
    config = json.loads(files("threebody.resources").joinpath("p2310_geology.json").read_text())
    return {entry["id"]: entry["required"] for entry in config["types"]}


class GeologicEvent(BaseModel):
    """Input rates and provenance are prescribed by the caller, not predicted here."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, allow_inf_nan=False)
    event_id: str = Field(min_length=1, max_length=80)
    landform_id: str
    state: Literal["dormant", "geothermal", "degassing", "effusive", "lava_flow",
                   "explosive", "cooling", "cryogenic"]
    start_s: float = Field(ge=0)
    end_s: float = Field(gt=0)
    latitude_deg: float = Field(ge=-90, le=90)
    longitude_deg: float = Field(ge=-180, lt=180)
    mass_flux_by_species_kg_s: dict[str, float]
    heat_flux_w: float = Field(ge=0)
    medium: Literal["VACUUM", "CONTINUUM", "UNAVAILABLE"]
    solid_particle_radius_m: float | None = Field(default=None, gt=0)
    solid_particle_species: tuple[str, ...] = ()
    rate_source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    preconditions: dict[str, Literal["PASS", "FAIL", "UNAVAILABLE"]]

    @model_validator(mode="after")
    def validate_event(self):
        required = geology_types().get(self.landform_id)
        if required is None or set(self.preconditions) - set(required):
            raise ValueError("unknown landform or precondition")
        if self.end_s <= self.start_s:
            raise ValueError("geologic interval must have positive length")
        if any(not species or not math.isfinite(rate) or rate < 0
               for species, rate in self.mass_flux_by_species_kg_s.items()):
            raise ValueError("invalid geologic mass flux")
        if any(self.mass_flux_by_species_kg_s.values()) and self.heat_flux_w == 0:
            raise ValueError("mass release requires a declared energy flux")
        if (bool(self.solid_particle_species) != (self.solid_particle_radius_m is not None)
                or set(self.solid_particle_species) - self.mass_flux_by_species_kg_s.keys()):
            raise ValueError("solid particle sizes and flux species must be declared together")
        return self


def geologic_event_budget(event: GeologicEvent, reservoir_kg: dict[str, float], energy_j: float):
    """Debit the supplied rates only for the interval supported by both inventories."""
    if (not math.isfinite(energy_j) or energy_j < 0
            or any(not key or not math.isfinite(value) or value < 0
                   for key, value in reservoir_kg.items())):
        raise ValueError("invalid geologic source reservoir")
    required = geology_types()[event.landform_id]
    conditions = {key: event.preconditions.get(key, "UNAVAILABLE") for key in required}
    rates = {name: rate for name, rate in event.mass_flux_by_species_kg_s.items() if rate > 0}
    status = "PRECONDITION_FAILED" if "FAIL" in conditions.values() else (
        "UNAVAILABLE" if "UNAVAILABLE" in conditions.values() or rates.keys() - reservoir_kg.keys()
        else "PRESCRIBED_EVENT_BUDGET"
    )
    duration = event.end_s - event.start_s
    active = 0.
    if status == "PRESCRIBED_EVENT_BUDGET" and event.state != "dormant":
        mass_limit = (reservoir_kg[key] / rate for key, rate in rates.items())
        heat_limit = energy_j / event.heat_flux_w if event.heat_flux_w else duration
        active = min(duration, heat_limit, *mass_limit)
    released = {name: min(reservoir_kg[name], active * rates.get(name, 0.))
                for name in reservoir_kg}
    heat = min(energy_j, active * event.heat_flux_w)
    plume = "UNAVAILABLE"
    if active > 0 and any(released[species] > 0 for species in event.solid_particle_species):
        if event.medium == "VACUUM":
            plume = "BALLISTIC_PARTICLE_SOURCE"
        elif event.medium == "CONTINUUM":
            plume = "ATMOSPHERIC_PARTICLE_SOURCE"
    result = {
        "model": "p2310_prescribed_geologic_budget_v1", "quality": status,
        "conditions": conditions, "active_duration_s": active,
        "released_kg": released, "remaining_kg": {key: value - released[key]
                                                for key, value in reservoir_kg.items()},
        "released_energy_j": heat, "remaining_energy_j": energy_j - heat,
        "particle_source_status": plume,
        "input_sha256": sha256_json({"event": event, "reservoir_kg": reservoir_kg,
                                    "energy_j": energy_j}),
    }
    return {**result, "result_sha256": sha256_json(result)}
