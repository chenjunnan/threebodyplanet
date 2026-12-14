"""Server-side inventory gate and shared freshwater footprint convention."""

from types import SimpleNamespace

import numpy as np
import pytest

from threebody.common.json import sha256_json
from threebody.physics.environment.lake_basin import connected_lake_basin
from threebody.web import closed_water_basin
from threebody.web.world_definition import ClosedWaterBasin


class Archive:
    manifest = {"grid": [1, 1], "result_sha256": "e" * 64, "coverage_s": [0., 3600.]}

    def __init__(self, temperature):
        self.temperature = temperature

    def iter_snapshots(self):
        return iter([SimpleNamespace(cells=[SimpleNamespace(
            surface_temperature_k=self.temperature, surface_pressure_pa=100000.,
        )])])


def test_verified_basin_uses_a_finite_separate_water_supply(monkeypatch):
    terrain = np.full((5, 5), 9.)
    terrain[2, 2] = 1.
    model = connected_lake_basin(terrain, np.ones_like(terrain), (2, 2))
    monkeypatch.setattr(closed_water_basin, "_geometry", lambda *_: model)
    scene = {"radius_m": 10., "terrain_model": {}, "terrain_modes": [], "sea_level_m": 0.,
             "terrain_contract_sha256": "a" * 64,
             "parameters": {"relief_m": 1, "terrain_shape_exponent": 1}}
    basin = ClosedWaterBasin(latitude_deg=0., longitude_deg=179.99, spacing_deg=.02,
                             half_cells=2, mass_kg=1000.)

    def surface(mass, temperature, data=scene):
        inputs = SimpleNamespace(closed_water_basin=basin.model_copy(update={"mass_kg": mass}),
                                 config_sha256="b" * 64)
        return closed_water_basin.closed_water_surface(Archive(temperature), inputs, data)

    result = surface(1000., 300.)
    assert result["retained_kg"] == result["inventory_kg"] == 1000.
    assert result["wet_cells"] == 1 and result["spilled_kg"] == 0.
    assert result["source_sha256"] == sha256_json({k: v for k, v in result.items()
                                                  if k != "source_sha256"})
    assert closed_water_basin.basin_level_at(result, 0., 179.99) == result["level_m"]
    assert closed_water_basin.basin_level_at(result, 0., -179.98) is None
    assert surface(0., 300.) is None
    assert surface(10000., 300.) is None  # a downstream receiver has not been configured
    assert surface(1000., 260.) is None
    assert surface(1000., 300., {**scene, "sea_level_m": 1.}) is None
    with pytest.raises(ValueError, match="crosses a pole"):
        ClosedWaterBasin(latitude_deg=88.99, longitude_deg=179.99, spacing_deg=.05,
                         half_cells=128, mass_kg=1000.)


def test_paired_basin_routes_only_excess_and_preserves_legacy(monkeypatch):
    terrain = np.full((9, 9), 10.)
    terrain[4, 3:8] = [2., 1., 4., -2., -3.]
    model = connected_lake_basin(terrain, np.ones_like(terrain), (4, 4))
    monkeypatch.setattr(closed_water_basin, "_geometry", lambda *_: model)
    scene = {"radius_m": 10., "terrain_model": {}, "terrain_modes": [], "sea_level_m": -5.,
             "terrain_contract_sha256": "a" * 64,
             "parameters": {"relief_m": 1, "terrain_shape_exponent": 1}}
    basin = ClosedWaterBasin(model="p2310_paired_water_basin_v2", latitude_deg=0.,
                             longitude_deg=179.99, spacing_deg=.02, half_cells=4, mass_kg=8000.)

    def surface(mass, data=scene):
        inputs = SimpleNamespace(closed_water_basin=basin.model_copy(update={"mass_kg": mass}),
                                 config_sha256="b" * 64)
        return closed_water_basin.closed_water_surface(Archive(300.), inputs, data)

    assert surface(1000.)["receiver"] is None
    result = surface(8000.)
    downstream = result["receiver"]
    assert result["level_m"] == 4.
    assert result["spilled_kg"] == downstream["retained_kg"]
    assert result["retained_kg"] + downstream["retained_kg"] == pytest.approx(8000.)
    assert downstream["level_m"] == pytest.approx((8000. / result["density_kg_m3"] - 10.) / 2)
    assert closed_water_basin.basin_level_at(result, 0., -179.95) == downstream["level_m"]
    assert closed_water_basin.basin_level_at(result, 0., -179.99) is None
    assert surface(20000.) is None
    assert surface(8000., {**scene, "sea_level_m": -2.}) is None


@pytest.mark.parametrize("outlet", ["edge", "fork", "lower_sill"])
def test_ambiguous_or_unbounded_receiver_is_unavailable(outlet):
    from threebody.physics.environment.lake_basin import spill_receiver

    terrain = np.full((9, 9), 10.)
    terrain[4, 4:8] = [1., 4., -2., -3.]
    if outlet == "edge":
        terrain[4, 8] = 4.
    elif outlet == "fork":
        terrain[2:4, 4] = [-1., 4.]
    else:
        terrain[4, 8] = 0.
    model = connected_lake_basin(terrain, np.ones_like(terrain), (4, 4))
    assert spill_receiver(model) is None


def test_paired_d01_revision_matches_both_captured_support_levels(tmp_path):
    import json
    import tarfile
    from pathlib import Path

    from threebody.web.world_service import world_snapshot

    gate = Path(__file__).resolve().parents[1] / "docs/development/p2310-evidence/gate1"
    for path in ("worlds/D01-D11-archives.tar.gz", "paired/D01-paired-revision.tar.gz"):
        with tarfile.open(gate / path) as archive:
            archive.extractall(tmp_path, filter="data")
    captures = json.loads((gate / "paired/environment-extensions.json").read_text())
    fixture = json.loads((gate / "basin/D01-paired.json").read_text())["basin"]
    for name in ("D01-lake", "D01-receiver"):
        frame = captures[name]
        identity = frame["identity"]
        lat, lon = identity["latitude"], identity["longitude"]
        snapshot = world_snapshot(tmp_path, identity["run"], identity["timeS"], lat, lon)
        basin = snapshot["liquids"]["closed_water_basin"]
        assert basin["source"] == fixture["source"]
        assert basin["inventory_kg"] == pytest.approx(
            basin["retained_kg"] + basin["receiver"]["retained_kg"]
        )
        level = closed_water_basin.basin_level_at(basin, lat, lon)
        assert level > snapshot["terrain"]["height_above_reference_radius_m"]
        assert level + .025 == pytest.approx(frame["surfaceM"], abs=.001)
