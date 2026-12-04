import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from threebody.physics.environment.geology import morphology_indices, tide_tensor, time_weights
from threebody.web.geology_contract import generate_morphology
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
        tide_tensor(masses, relative @ rotation.T, 6e6), rotation @ initial @ rotation.T,
    )
    with pytest.raises(ValueError):
        tide_tensor(masses, np.eye(3), 6e6)


def test_time_weighting_and_molten_relief_counterexample():
    np.testing.assert_allclose(time_weights([0, 1, 10]), [.05, .5, .45])
    with pytest.raises(ValueError):
        time_weights([0, 1, 1])
    low = morphology_indices(1e-8, 0, .01, 100, .2, 0, 0, 0)
    high = morphology_indices(1e-5, 0, .01, 100, .2, 0, 0, 0)
    melt = morphology_indices(1e-5, 0, .01, 100, .2, 0, 0, 1)
    assert low["fracture"] < high["fracture"] == melt["fracture"]
    assert melt["ruggedness"] < high["ruggedness"]


def test_v3_height_matches_game_and_surface_at_poles_seams_and_features():
    if not shutil.which("node"):
        pytest.skip("Node required for shared height comparison")
    seed, relief = 236, 60000.
    base = environment_terrain_model(
        seed, reference_temperature_k=400., reference_pressure_pa=600.,
        rotation_parameter_q=.018, surface_water_mass_fraction=.001,
    )
    profile = {"indices": morphology_indices(.001, .0002, .018, 150., .4, 1., .8, 0.),
               "surface_gravity_m_s2": 9.8, "magma_fraction": 0., "semantics": "PRIOR",
               "tide": {"peak_body_fixed_principal_axis": [1., 0., 0.]}}
    model = generate_morphology(base, profile, seed, 6e6, relief)
    points = [[0, 0, 1], [0, 0, -1], [2**-.5, 2**-.5, 0], [-1, 0, 0]]
    points += [fault["center_unit"] for fault in model["faults"]]
    points += [basin["center_unit"] for basin in model["basins"]]
    modes = terrain_modes(seed)
    expected = environment_terrain_height(np.asarray(points), modes, model, relief, .72)
    script = '''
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
'''
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=Path(__file__).resolve().parents[1],
        input=json.dumps(dict(points=points, mode=modes, model=model, relief=relief)),
        text=True, capture_output=True, check=True,
    )
    np.testing.assert_allclose(np.array(json.loads(result.stdout)).T,
                               np.stack([expected, expected]), atol=.004)
