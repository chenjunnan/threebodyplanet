"""Resolve P2310 procedural diagnostics at stable archive cell/time windows."""

from __future__ import annotations

import math
from functools import lru_cache

from threebody.physics.environment.atmospheric_optics import stellar_local_frame
from threebody.physics.environment.procedural_priors import (
    MODEL,
    draw_uniform,
    liquid_candidates,
    local_incident_flux,
    volcanic_prior,
    weather_prior,
)
from threebody.web.integrated_environment_science import _point_payload, _snapshot_bracket

WEATHER_WINDOW_S = 3 * 3600
VOLCANIC_WINDOW_S = 86400


def has_procedural_environment(definition) -> bool:
    return bool(definition and definition.world_id.startswith("p2310-")
                and "p2310_candidate_config_sha256" in definition.generation_provenance)


@lru_cache(maxsize=12)
def _window_source(reader, start):
    return _snapshot_bracket(reader, start), reader.forcing.sample(start)


def procedural_environment(reader, point, t, world_id):
    config = reader.config
    start, end = reader.manifest["coverage_s"]
    grid = point["grid_source"]
    cell_id = grid["cell_id"]
    latitude_rad = math.radians(grid["latitude_center_deg"])
    longitude_rad = math.radians(grid["longitude_center_deg"])
    seed = reader.manifest["result_sha256"]

    def sample(duration):
        last_window = max(0, math.ceil((end - start) / duration) - 1)
        window = min(last_window, math.floor((t - start) / duration))
        anchor = start + window * duration
        bracket, forcing = _window_source(reader, anchor)
        state = _point_payload(
            reader, *bracket, grid["latitude_center_deg"], grid["longitude_center_deg"],
        )
        phase = (config.longitude_phase_rad + config.rotation_rate_rad_s * anchor + longitude_rad)
        up = stellar_local_frame(config.rotation_axis, latitude_rad, phase)[1]

        def draw(process):
            return draw_uniform(seed, cell_id, window, process)

        return state["fields"], forcing, up, draw, {
            "window_index": window, "start_s": anchor, "end_s": min(end, anchor + duration),
            "cadence_s": duration,
            "environment_bracket_s": state["interpolation"]["source_bracket_s"],
            "orbit_bracket_s": list(forcing.source_bracket_s),
        }

    def value(fields, name):
        field = fields[name]
        return field["value"] if field["quality"] not in {"UNAVAILABLE", "UNCERTAIN"} else None

    fields = point["fields"]
    liquids = liquid_candidates(
        value(fields, "surface_temperature"), fields["surface_pressure"]["value"],
        point["gas_partial_pressures_pa"],
    )
    fields, forcing, up, draw, weather_window = sample(WEATHER_WINDOW_S)
    weather = weather_prior(
        value(fields, "air_temperature"), fields["surface_pressure"]["value"],
        value(fields, "relative_humidity"), value(fields, "water_vapor"),
        local_incident_flux(up, forcing),
        draw("weather-cloud"), draw("weather-precipitation"),
    )
    fields, forcing, up, draw, volcanic_window = sample(VOLCANIC_WINDOW_S)
    volcano = volcanic_prior(
        value(fields, "surface_temperature"), latitude_rad, up, config,
        reader.forcing.stellar_masses_kg, forcing.relative_positions_m,
        draw("volcanic-vent"), cryo=world_id == "p2310-d07",
    )
    return {
        "model": MODEL, "quality": "PROCEDURAL_GAMEPLAY_PRIOR",
        "source": {**grid, "run_id": reader.manifest["run_id"], "world_id": world_id,
                   "environment_sha256": seed, "seed": seed,
                   "orbit_sha256": reader.forcing.source_sha256},
        "nonwater_liquids": liquids,
        "water_weather": {**weather, "window": weather_window},
        "volcanic_vent": {**volcano, "window": volcanic_window},
    }
