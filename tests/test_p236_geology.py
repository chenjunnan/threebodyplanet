import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from threebody.physics.environment.geology import morphology_indices, tide_tensor, time_weights
from threebody.web.geology_contract import generate_morphology, strengthen_regions
from threebody.web.planet_scenarios import (
    environment_terrain_height,
    environment_terrain_model,
    terrain_modes,
)


def test_tides_superpose_before_norm_and_rotate_covariantly():
    masses = [5e28, 5e28, 5e28]
    relative = np.eye(3) * 1e10
    assert np.max(np.abs(tide_tensor(masses, relative, 6e6))) < 1e-25
    relative[1] *= 2
    initial = tide_tensor(masses, relative, 6e6)
    np.testing.assert_allclose(initial, initial.T)
    assert abs(np.trace(initial)) < 1e-25
    np.testing.assert_allclose(tide_tensor(masses, relative / 2, 6e6), 8 * initial)
    rotation = np.roll(np.eye(3), 1, axis=1)
    np.testing.assert_allclose(
        tide_tensor(masses, relative @ rotation.T, 6e6),
        rotation @ initial @ rotation.T,
    )
    with pytest.raises(ValueError):
        tide_tensor(masses, np.eye(3), 6e6)


def test_time_weighting_and_molten_relief_counterexample():
    np.testing.assert_allclose(time_weights([0, 1, 10]), [0.05, 0.5, 0.45])
    with pytest.raises(ValueError):
        time_weights([0, 1, 1])
    low = morphology_indices(1e-8, 0, 0.01, 100, 0.2, 0, 0, 0)
    high = morphology_indices(1e-5, 0, 0.01, 100, 0.2, 0, 0, 0)
    melt = morphology_indices(1e-5, 0, 0.01, 100, 0.2, 0, 0, 1)
    assert low["fracture"] < high["fracture"] == melt["fracture"]
    assert melt["ruggedness"] < high["ruggedness"]


@pytest.mark.parametrize("upgraded", [False, True])
def test_height_matches_game_and_surface_at_poles_seams_and_features(upgraded):
    if not shutil.which("node"):
        pytest.skip("Node required for shared height comparison")
    seed, relief = 236, 60000.0
    base = environment_terrain_model(
        seed,
        reference_temperature_k=400.0,
        reference_pressure_pa=600.0,
        rotation_parameter_q=0.018,
        surface_water_mass_fraction=0.001,
    )
    profile = {
        "indices": morphology_indices(0.001, 0.0002, 0.018, 150.0, 0.4, 1.0, 0.8, 0.0),
        "surface_gravity_m_s2": 9.8,
        "magma_fraction": 0.0,
        "semantics": "PRIOR",
        "tide": {"peak_body_fixed_principal_axis": [1.0, 0.0, 0.0]},
    }
    model = generate_morphology(base, profile, seed, 6e6, relief)
    points = [[0, 0, 1], [0, 0, -1], [2**-0.5, 2**-0.5, 0], [-1, 0, 0]]
    if upgraded:
        old_count = len(model["faults"])
        previous = json.loads(json.dumps(model))
        model = strengthen_regions(model, profile, 6e6, relief)
        assert model["model"] == "planetary_terrain_v4"
        assert len(model["faults"]) == 2 * old_count
        assert all(first["half_width_rad"] < old["half_width_rad"]
                   for first, old in zip(model["ridges"], previous["ridges"], strict=True))
        assert all(abs(np.dot(f["center_unit"], f["great_circle_normal_unit"])) < 1e-10
                   for f in model["faults"][old_count:])
    points += [fault["center_unit"] for fault in model["faults"]]
    points += [basin["center_unit"] for basin in model["basins"]]
    modes = terrain_modes(seed)
    expected = environment_terrain_height(np.asarray(points), modes, model, relief, 0.72)
    script = """
import fs from 'node:fs';
import vm from 'node:vm';
import {terrainHeight} from './game/src/physics.ts';
const {points,mode,model,relief}=JSON.parse(fs.readFileSync(0,'utf8'));
const window={};
vm.runInNewContext(fs.readFileSync('./src/threebody/web/static/ground-view.js','utf8'),{window});
const scene={terrain_modes:mode,terrain_model:model,parameters:{
  relief_m:relief,terrain_shape_exponent:.72
}};
console.log(JSON.stringify(points.map(p=>[
  terrainHeight(p,mode,model,relief,.72),
  window.planetSurfaceHeight(scene,Math.asin(p[2]),Math.atan2(p[1],p[0]))
])));
"""
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=Path(__file__).resolve().parents[1],
        input=json.dumps(dict(points=points, mode=modes, model=model, relief=relief)),
        text=True,
        capture_output=True,
        check=True,
    )
    np.testing.assert_allclose(
        np.array(json.loads(result.stdout)).T, np.stack([expected, expected]), atol=0.004
    )


def test_vacuum_world_draft_removes_volatile_ice_without_removing_material_slot():
    from threebody.web.world_creation import DraftRequest, draft_world

    draft = draft_world(DraftRequest(world_id="dry-test", name="dry", seed=23605, profile="vacuum"))
    profile = {
        item.material_id: item.mass_fraction
        for item in draft.environment.material_profile.components
    }
    assert profile["water_ice"] == 0
    assert draft.environment.atmosphere.column_mass_kg_m2 == 0
    assert draft.terrain.model == "planetary_terrain_v3"


def test_thin_air_disk_quadrature_cannot_amplify_incident_starlight():
    from threebody.web.planet_scenarios import _stellar_disk_transmission

    visible, transmission = _stellar_disk_transmission(1.2, 0.012, [1e-12, 1e-10, 1e-6])
    assert visible == 1
    assert all(0 <= channel <= visible for channel in transmission)
