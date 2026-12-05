from __future__ import annotations

import math
from bisect import bisect_right
from pathlib import Path
from typing import Any

import numpy as np

from threebody.errors import ConfigError
from threebody.physics.environment.atmospheric_optics import (
    OpticalAtmosphere,
    OpticalStar,
    atmospheric_optics,
    stellar_local_frame,
)
from threebody.physics.environment.integrated_archive import (
    IntegratedEnvironmentArchiveReader,
)
from threebody.physics.environment.integrated_solver import liquid_water_dew_point_k


def _cell_id(latitude_deg: float, longitude_deg: float, latitude_count: int,
             longitude_count: int) -> int:
    if not math.isfinite(latitude_deg) or not -90.0 <= latitude_deg <= 90.0:
        raise ConfigError("environment latitude must be finite and in [-90, 90]")
    if not math.isfinite(longitude_deg) or not -180.0 <= longitude_deg <= 180.0:
        raise ConfigError("environment longitude must be finite and in [-180, 180]")
    latitude_index = min(
        latitude_count - 1,
        max(0, int((math.sin(math.radians(latitude_deg)) + 1.0) * latitude_count / 2.0)),
    )
    normalized_longitude = longitude_deg if longitude_deg < 180.0 else -180.0
    longitude_index = min(
        longitude_count - 1,
        max(0, int((normalized_longitude + 180.0) * longitude_count / 360.0)),
    )
    return latitude_index * longitude_count + longitude_index


def _field(value: Any, unit: str, quality: str) -> dict[str, Any]:
    return {"value": value, "unit": unit, "quality": quality}


def _point_payload(reader: IntegratedEnvironmentArchiveReader, before, after,
                   fraction: float, latitude_deg: float, longitude_deg: float):
    latitude_count, longitude_count = reader.manifest["grid"]
    cell_id = _cell_id(
        latitude_deg, longitude_deg, latitude_count, longitude_count
    )
    first = before.cells[cell_id]
    second = after.cells[cell_id]

    def interpolate(name: str):
        left = getattr(first, name)
        right = getattr(second, name)
        if left is None or right is None:
            return None
        return left + fraction * (right - left)

    categorical = first if fraction < 0.5 else second
    quality = categorical.quality
    flags = set(first.uncertainty_flags) | set(second.uncertainty_flags)
    vapor = interpolate("water_vapor_kg_m2")
    source_quality = {first.quality["humidity"], second.quality["humidity"]}
    dew_point = None
    if "UNCERTAIN" in source_quality or "SUPERCRITICAL_WATER_UNCERTAIN" in flags:
        dew_quality = "UNCERTAIN"
    elif "UNAVAILABLE" in source_quality or vapor is None or vapor == 0.0:
        dew_quality = "UNAVAILABLE"
    else:
        # Match the vapor-pressure proxy used by the solver's humidity diagnostic.
        dew_point = liquid_water_dew_point_k(reader.config.surface_gravity_m_s2 * vapor)
        dew_quality = "PARAMETERIZED" if dew_point is not None else "UNCERTAIN"
    gas = {
        name: first.gas_mole_fractions[name] + fraction * (
            second.gas_mole_fractions[name] - first.gas_mole_fractions[name]
        )
        for name in first.gas_mole_fractions
    }
    partial_pressures = {
        name: first.gas_partial_pressures_pa[name] + fraction * (
            second.gas_partial_pressures_pa[name]
            - first.gas_partial_pressures_pa[name]
        )
        for name in first.gas_partial_pressures_pa
    }
    return {
        "schema_version": "environment-point-state-v1",
        "model_id": reader.manifest["model_id"],
        "run_id": reader.manifest["run_id"], "world_id": reader.manifest["world_id"],
        "config_sha256": reader.manifest["config_sha256"],
        "forcing_source_sha256": reader.manifest["forcing_source_sha256"],
        "result_sha256": reader.manifest["result_sha256"],
        "coverage_s": reader.manifest["coverage_s"],
        "fidelity_mode": reader.manifest["fidelity_mode"],
        "query": {"t_s": before.t_s + fraction * (after.t_s - before.t_s),
                  "latitude_deg": latitude_deg, "longitude_deg": longitude_deg},
        "grid_source": {
            "cell_id": cell_id,
            "latitude_center_deg": first.latitude_deg,
            "longitude_center_deg": first.longitude_deg,
            "grid": reader.manifest["grid"],
        },
        "interpolation": {
            "method": "EXACT" if before.t_s == after.t_s else "LINEAR_STATE",
            "source_bracket_s": [before.t_s, after.t_s],
            "categorical_source_t_s": categorical.t_s if hasattr(categorical, "t_s") else (
                before.t_s if fraction < 0.5 else after.t_s
            ),
        },
        "fields": {
            "surface_temperature": _field(
                interpolate("surface_temperature_k"), "K", quality["surface_temperature_k"]
            ),
            "air_temperature": _field(
                interpolate("air_temperature_k"), "K", quality["air_temperature_k"]
            ),
            "surface_pressure": _field(
                interpolate("surface_pressure_pa"), "Pa", quality["surface_pressure_pa"]
            ),
            "air_density": _field(
                interpolate("air_density_kg_m3"), "kg/m3", quality["surface_pressure_pa"]
            ),
            "specific_humidity": _field(
                interpolate("specific_humidity_kg_kg"), "kg/kg", quality["humidity"]
            ),
            "relative_humidity": _field(
                interpolate("relative_humidity"), "1", quality["humidity"]
            ),
            "dew_point": {
                **_field(dew_point, "K", dew_quality),
                "method_id": "m73_bolton_liquid_dew_point_v1",
            },
            "eastward_wind": _field(
                interpolate("eastward_wind_m_s"), "m/s", quality["wind"]
            ),
            "northward_wind": _field(
                interpolate("northward_wind_m_s"), "m/s", quality["wind"]
            ),
            "cloud_fraction": _field(
                interpolate("cloud_fraction"), "1", quality["precipitation"]
            ),
            "precipitation_rate": _field(
                interpolate("precipitation_rate_kg_m2_s"), "kg/m2/s",
                quality["precipitation"],
            ),
            "liquid_water": _field(
                interpolate("liquid_water_kg_m2"), "kg/m2", "COMPUTED"
            ),
            "ice": _field(interpolate("ice_kg_m2"), "kg/m2", "COMPUTED"),
            "water_vapor": _field(vapor, "kg/m2", quality["humidity"]),
            "supercritical_water": _field(
                interpolate("supercritical_water_kg_m2"), "kg/m2",
                quality["surface_phase"],
            ),
            "magma_fraction": _field(
                interpolate("magma_fraction"), "1", quality["surface_phase"]
            ),
            "surface_material_liquid_fraction": _field(
                interpolate("surface_material_liquid_fraction"), "1",
                quality["surface_phase"],
            ),
        },
        "gas_mole_fractions": gas,
        "gas_partial_pressures_pa": partial_pressures,
        "weather": {
            "state": categorical.weather_state,
            "precipitation_phase": categorical.precipitation_phase,
            "active_events": list(categorical.active_events),
            "quality": quality["precipitation"],
        },
        "water_phase_regime": categorical.water_phase_regime,
        "uncertainty_flags": sorted(flags),
    }


def _snapshot_bracket(reader, t_s):
    if reader.manifest["status"] != "COMPLETED":
        raise ConfigError("environment queries require a COMPLETED archive")
    if not math.isfinite(t_s):
        raise ConfigError("environment query time must be finite")
    if not reader.manifest["coverage_s"][0] <= t_s <= reader.manifest["coverage_s"][1]:
        raise ConfigError("environment query time outside archive coverage")
    segments = reader.manifest["segments"]
    # Between segments, keep the last snapshot of the preceding segment.
    first_segment = max(0, bisect_right(segments, t_s, key=lambda e: e["t_start_s"]) - 1)
    before = None
    after = None
    for snapshot in reader.iter_snapshots(first_segment=first_segment):
        if snapshot.t_s <= t_s:
            before = snapshot
        if snapshot.t_s >= t_s:
            after = snapshot
            break
    if before is None or after is None:
        raise ConfigError("environment query time outside archive coverage")
    fraction = 0.0 if before.t_s == after.t_s else (
        (t_s - before.t_s) / (after.t_s - before.t_s)
    )
    return before, after, fraction

def query_integrated_environment_point(
    environment_dir: str | Path, m5a_run_dir: str | Path, *, t_s: float,
    latitude_deg: float, longitude_deg: float,
    optics_view: tuple[float, float, float] | None = None,
    verified_reader: IntegratedEnvironmentArchiveReader | None = None,
) -> dict[str, Any]:
    reader = verified_reader or IntegratedEnvironmentArchiveReader(environment_dir, m5a_run_dir)
    before, after, fraction = _snapshot_bracket(reader, t_s)
    result = _point_payload(reader, before, after, fraction, latitude_deg, longitude_deg)
    if optics_view is not None:
        result["atmospheric_optics_v3"] = _point_optics(
            reader, result, t_s, latitude_deg, longitude_deg, optics_view,
        )
    return result


def _point_optics(
    reader: IntegratedEnvironmentArchiveReader, point: dict, t_s: float,
    latitude_deg: float, longitude_deg: float, optics_view: tuple[float, float, float],
) -> dict:
    height, elevation_deg, azimuth_deg = optics_view
    if not (-100_000 <= height <= 100_000 and -90 <= elevation_deg <= 90
            and -180 <= azimuth_deg <= 180):
        raise ValueError("optics observer height or view angle outside supported range")
    if (reader.m5a_run_dir / "initial_state.json").is_symlink():
        raise ConfigError("optics initial-state symlink forbidden")
    config = reader.config
    sample = reader.forcing.sample(t_s)
    orbit_times = reader.forcing.times_s
    right = min(len(orbit_times) - 1, int(np.searchsorted(orbit_times, t_s, side="right")))
    orbit_slice = slice(right - 1, right + 1)
    frame = stellar_local_frame(
        config.rotation_axis, math.radians(latitude_deg),
        math.radians(longitude_deg) + config.longitude_phase_rad + config.rotation_rate_rad_s * t_s,
    )
    observer_radius = config.planet_radius_m + height
    stars = []
    for i, star_radius_m in enumerate(reader.forcing.star_radii_m):
        luminosity = float(reader.forcing.luminosities[i])
        distance = math.sqrt(luminosity / (4.0 * math.pi * float(sample.stellar_flux_w_m2[i])))
        local_position = frame @ (sample.star_direction_inertial[i] * distance)
        local_position[1] -= observer_radius
        stars.append(OpticalStar(f"star-{i + 1}", luminosity, star_radius_m, tuple(local_position)))
    fields = point["fields"]
    cloud = fields["cloud_fraction"]
    elevation, azimuth = map(math.radians, (elevation_deg, azimuth_deg))
    return atmospheric_optics(
        OpticalAtmosphere(
            fields["surface_pressure"]["value"], sum(point["gas_partial_pressures_pa"].values()),
            fields["air_temperature"]["value"], config.surface_gravity_m_s2,
            point["gas_mole_fractions"],
            cloud_fraction=cloud["value"] if cloud["quality"] != "UNAVAILABLE" else None,
            source_flags=tuple(point["uncertainty_flags"]),
        ),
        stars, radius_m=config.planet_radius_m, observer_height_m=height,
        view_direction=(
            math.cos(elevation) * math.sin(azimuth), math.sin(elevation),
            math.cos(elevation) * math.cos(azimuth),
        ),
        source={
            "data_kind": "COMMITTED_M5A_M7_2_M7_3", "t_s": t_s,
            "latitude_deg": latitude_deg, "longitude_deg": longitude_deg,
            "initial_state_sha256": reader.forcing.source_contract["initial_state_sha256"],
            "config_sha256": point["config_sha256"],
            "forcing_source_sha256": point["forcing_source_sha256"],
            "result_sha256": point["result_sha256"],
            "orbit_source_bracket_s": list(sample.source_bracket_s),
            "environment_source_bracket_s": point["interpolation"]["source_bracket_s"],
            "display_orbit": {
                "times_s": orbit_times[orbit_slice].tolist(),
                "relative_positions_m": (
                    reader.forcing.relative_positions_m[orbit_slice].tolist()
                ),
                "rotation_axis": list(config.rotation_axis),
                "rotation_rate_rad_s": config.rotation_rate_rad_s,
                "longitude_phase_rad": config.longitude_phase_rad,
            },
        },
    )


def query_integrated_environment_series(
    environment_dir: str | Path, m5a_run_dir: str | Path, *, latitude_deg: float,
    longitude_deg: float, start_s: float | None = None, end_s: float | None = None,
    max_points: int = 500,
) -> dict[str, Any]:
    if not 2 <= max_points <= 5000:
        raise ConfigError("environment series max_points must be in [2, 5000]")
    if any(
        value is not None and not math.isfinite(value)
        for value in (start_s, end_s)
    ):
        raise ConfigError("environment series times must be finite")
    if start_s is not None and end_s is not None and start_s > end_s:
        raise ConfigError("environment series start exceeds end")
    reader = IntegratedEnvironmentArchiveReader(environment_dir, m5a_run_dir)
    if reader.manifest["status"] != "COMPLETED":
        raise ConfigError("environment queries require a COMPLETED archive")
    snapshots = [
        snapshot for snapshot in reader.iter_snapshots()
        if (start_s is None or snapshot.t_s >= start_s)
        and (end_s is None or snapshot.t_s <= end_s)
    ]
    if not snapshots:
        raise ConfigError("environment series range contains no committed samples")
    if len(snapshots) > max_points:
        indices = sorted(set(
            round(index * (len(snapshots) - 1) / (max_points - 1))
            for index in range(max_points)
        ))
        selected = [snapshots[index] for index in indices]
        sampling = "UNIFORM_INDEX_ENDPOINTS_PRESERVED"
    else:
        selected = snapshots
        sampling = "ALL_COMMITTED_SAMPLES"
    rows = [
        _point_payload(reader, snapshot, snapshot, 0.0, latitude_deg, longitude_deg)
        for snapshot in selected
    ]
    return {
        "schema_version": "environment-series-v1",
        "model_id": reader.manifest["model_id"], "run_id": reader.manifest["run_id"],
        "result_sha256": reader.manifest["result_sha256"],
        "config_sha256": reader.manifest["config_sha256"],
        "forcing_source_sha256": reader.manifest["forcing_source_sha256"],
        "coverage_s": reader.manifest["coverage_s"], "sampling": sampling,
        "source_count": len(snapshots), "returned_count": len(rows), "rows": rows,
        "events": [
            event for event in reader.events()
            if (
                start_s is None
                or event["end_t_s"] is None
                or event["end_t_s"] >= start_s
            )
            and (end_s is None or event["start_t_s"] <= end_s)
        ],
    }


def query_integrated_environment_tile(
    environment_dir: str | Path, m5a_run_dir: str | Path, *,
    time_index: int, level: int,
) -> dict[str, Any]:
    if time_index < 0 or level < 0 or level > 4:
        raise ConfigError("invalid environment tile index or level")
    reader = IntegratedEnvironmentArchiveReader(environment_dir, m5a_run_dir)
    if reader.manifest["status"] != "COMPLETED":
        raise ConfigError("environment queries require a COMPLETED archive")
    snapshot = next(
        (value for value in reader.iter_snapshots() if value.time_index == time_index), None
    )
    if snapshot is None:
        raise ConfigError("unknown environment tile time index")
    source_lat, source_lon = reader.manifest["grid"]
    factor = 2**level
    if source_lat % factor or source_lon % factor:
        raise ConfigError("tile level is incompatible with stored grid")
    target_lat, target_lon = source_lat // factor, source_lon // factor
    fields = (
        "surface_temperature_k", "air_temperature_k", "surface_pressure_pa",
        "relative_humidity", "eastward_wind_m_s", "northward_wind_m_s",
        "cloud_fraction", "precipitation_rate_kg_m2_s", "liquid_water_kg_m2",
        "ice_kg_m2", "magma_fraction",
        "supercritical_water_kg_m2",
    )
    rows = []
    for latitude_index in range(target_lat):
        for longitude_index in range(target_lon):
            cells = []
            for di in range(factor):
                for dj in range(factor):
                    source_index = (
                        (latitude_index * factor + di) * source_lon
                        + longitude_index * factor + dj
                    )
                    cells.append(snapshot.cells[source_index])
            values = {}
            for name in fields:
                available = [getattr(cell, name) for cell in cells
                             if getattr(cell, name) is not None]
                values[name] = None if not available else sum(available) / len(available)
            rows.append({
                "tile_cell_index": latitude_index * target_lon + longitude_index,
                "source_cell_ids": [cell.cell_id for cell in cells],
                "latitude_deg": sum(cell.latitude_deg for cell in cells) / len(cells),
                "longitude_deg": sum(cell.longitude_deg for cell in cells) / len(cells),
                "fields": values,
                "gas_mole_fractions": {
                    name: sum(
                        cell.gas_mole_fractions[name] for cell in cells
                    ) / len(cells)
                    for name in cells[0].gas_mole_fractions
                },
                "gas_partial_pressures_pa": {
                    name: sum(
                        cell.gas_partial_pressures_pa[name] for cell in cells
                    ) / len(cells)
                    for name in cells[0].gas_partial_pressures_pa
                },
                "weather_states": sorted({cell.weather_state for cell in cells}),
                "active_events": sorted({
                    event for cell in cells for event in cell.active_events
                }),
                "quality": {
                    name: sorted({cell.quality[name] for cell in cells})
                    for name in cells[0].quality
                },
                "uncertainty_flags": sorted({
                    flag for cell in cells for flag in cell.uncertainty_flags
                }),
            })
    return {
        "schema_version": "environment-tile-v1",
        "model_id": reader.manifest["model_id"], "run_id": reader.manifest["run_id"],
        "result_sha256": reader.manifest["result_sha256"],
        "config_sha256": reader.manifest["config_sha256"],
        "forcing_source_sha256": reader.manifest["forcing_source_sha256"],
        "coverage_s": reader.manifest["coverage_s"],
        "fidelity_mode": reader.manifest["fidelity_mode"],
        "t_s": snapshot.t_s, "time_index": time_index, "level": level,
        "time_index_range": [
            0, reader.manifest["performance"]["output_count"] - 1
        ],
        "source_grid": [source_lat, source_lon], "grid": [target_lat, target_lon],
        "aggregation": "EQUAL_AREA_ARITHMETIC_MEAN_NO_PHYSICS_RECOMPUTE",
        "units": {
            "surface_temperature_k": "K", "air_temperature_k": "K",
            "surface_pressure_pa": "Pa", "relative_humidity": "1",
            "eastward_wind_m_s": "m/s", "northward_wind_m_s": "m/s",
            "cloud_fraction": "1", "precipitation_rate_kg_m2_s": "kg/m2/s",
            "liquid_water_kg_m2": "kg/m2", "ice_kg_m2": "kg/m2",
            "magma_fraction": "1",
            "supercritical_water_kg_m2": "kg/m2",
            "gas_mole_fractions": "1",
            "gas_partial_pressures_pa": "Pa",
        },
        "cells": rows,
    }
