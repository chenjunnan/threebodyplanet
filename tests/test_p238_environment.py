from math import cos, pi, radians, sin

import numpy as np
import pytest

from threebody.physics.environment.atmospheric_optics import OpticalStar
from threebody.physics.environment.atmospheric_optics_v4 import _paths, layered_visible_optics
from threebody.physics.environment.integrated_environment_v2 import (
    EnvironmentV2,
    Forcing,
    ParticleSource,
    PhaseLaw,
    Reaction,
    Species,
)
from threebody.physics.environment.liquid_properties import (
    liquid_level_m,
    pure_liquid_properties,
)

SOURCE = "0" * 64


def setting(temperature=280):
    shape = (2, 4, 2)
    full = lambda value: np.full(shape, value, dtype=float)  # noqa: E731
    east = full(.006)
    north = full(-.003)
    north[-1] = 0.
    vertical = full(.001)
    vertical[..., -1] = 0.
    return Forcing(full(temperature), full(10), full(20000), east, north, vertical)


def test_finite_inventory_transports_condenses_and_deposits():
    species = (Species("H2O", .018, {"H": 2, "O": 1}), Species("N2", .028, {"N": 2}))
    pressure = pure_liquid_properties("H2O", 280)["properties"]
    assert 980 < pressure["saturation_pressure_pa"] < 1000
    law = PhaseLaw(
        "H2O", "liquid", (274., 332.), pressure["latent_heat_j_kg"] * .018, 10, .4,
        SOURCE, lambda t: np.array([
            pure_liquid_properties("H2O", k)["properties"]["saturation_pressure_pa"] for k in t
        ]),
    )
    engine = EnvironmentV2(species, [0, 120, 280], [law])
    gas = np.zeros((2, 4, 2, 2))
    gas[..., 1] = 15_000
    gas[0, -1, :, 0] = 7_000
    initial = engine.initialize(gas)
    evolved, diagnostics = engine.advance(initial, setting(), 25, max_step_s=1)
    fine, _ = engine.advance(initial, setting(), 25, max_step_s=.5)
    assert np.all(initial.gas == gas)
    assert evolved.condensate.sum() > 0
    assert evolved.deposited.sum() > 0
    assert evolved.gas[0, 0, :, 0].sum() > 0  # advection across antimeridian
    assert evolved.heat_j_m2.sum() > 0
    assert np.max(np.abs(engine.pressure(evolved, setting()) -
                         engine.pressure(initial, setting()))) > 0
    assert engine.budget(evolved) == pytest.approx(engine.budget(initial), rel=1e-12)
    assert evolved.condensate.sum() == pytest.approx(fine.condensate.sum(), rel=.035)
    assert diagnostics["phase_support"]["H2O"] == "PARAMETERIZED"
    clear = engine.initialize(gas * np.array([0, 1]))
    evolved_clear, _ = engine.advance(clear, setting(), 1, max_step_s=1)
    assert not np.any(evolved_clear.condensate)


def test_reactions_advance_with_positive_extents_and_reject_atom_creation():
    species = (Species("H", .001, {"H": 1}), Species("H2", .002, {"H": 2}))
    # Solver fixture only; no photochemical claim for this test coefficient.
    fixture = Reaction("fixture", {"H": -2, "H2": 1}, .1, 0, (200, 400), (0, 1000), 1, SOURCE)
    with pytest.raises(ValueError, match="element"):
        EnvironmentV2(species, [0, 1, 2], reactions=[
            Reaction("bad", {"H": -1, "H2": 1}, .1, 0, (200, 400), (0, 1000), 1, SOURCE)
        ])
    engine = EnvironmentV2(species, [0, 1, 2], reactions=[fixture])
    gas = np.zeros((2, 4, 2, 2))
    gas[..., 0] = 2
    initial = engine.initialize(gas)
    evolved, diagnostics = engine.advance(initial, setting(), 10., max_step_s=.1)
    assert diagnostics["reaction_extent_mol_m2_sum"]["fixture"] > 0
    assert np.all(evolved.gas >= 0)
    assert engine.budget(evolved) == pytest.approx(engine.budget(initial), rel=1e-12)


def test_liquid_hypsometry_and_reference_domains():
    assert liquid_level_m([0, 2, 3], [1, 1, 1], 4) == pytest.approx(3)
    assert liquid_level_m([0, 2, 3], [1, 1, 1], 7) == pytest.approx(4)
    assert liquid_level_m([10], [1], 0) is None
    methane = pure_liquid_properties("CH4", 100)
    assert 420 < methane["properties"]["density_kg_m3"] < 450
    assert pure_liquid_properties("CH4", 190)["quality"] == "UNAVAILABLE"
    assert pure_liquid_properties("H2SO4_H2O", 300)["quality"] == "UNAVAILABLE"


def test_finite_particle_lift_requires_atmosphere_and_surface_inventory():
    engine = EnvironmentV2(
        [Species("N2", .028, {"N": 2}), Species("dust", .056, {"Si": 1, "O": 2})], [0, 1, 2],
    )
    gas = np.zeros((2, 4, 2, 2))
    gas[..., 0] = 10
    surface = np.zeros((2, 4, 2))
    surface[0, -1, 1] = 2
    particles = ParticleSource("dust", np.full((2, 4), .5), .3, .1, .02, SOURCE)
    initial = engine.initialize(gas, surface)
    result, diagnostic = engine.advance(initial, setting(), 2, max_step_s=1, particles=particles)
    assert 0 < result.condensate[..., 1].sum() < 2
    assert diagnostic["particle_lift_mol_m2_sum"] > 0
    assert engine.budget(result) == pytest.approx(engine.budget(initial), rel=1e-12)
    vacuum, _ = engine.advance(engine.initialize(gas*0, surface), setting(), 2, max_step_s=1,
                               particles=particles)
    assert not np.any(vacuum.condensate)


def test_spherical_optics_angle_series_vacuum_and_linear_star_addition():
    radius, orbit = 6.371e6, 1.5e11
    assert _paths(radius, 1., np.array([radius, radius + 100]))[0, 0] == pytest.approx(100)
    assert _paths(radius, -.2, np.array([radius, radius + 100]))[0, 0] == 0
    layer = [{"z_m": 1000.*i, "P_Pa": 101325*np.exp(-i/8), "T_K": 280} for i in range(32)]
    angle_series = [90, 60, 30, 15, 5, 1, 0, -1, -6, -12, -18]

    def star(i, angle):
        a = radians(angle)
        return OpticalStar(f"star-{i}", 3.828e26, 6.957e8, (0, orbit*sin(a), orbit*cos(a)))

    results = [
        layered_visible_optics(radius, 0, layer, {"nitrogen": 1.}, [star(1, angle)],
                                (0, .3, 1), {})
        for angle in angle_series
    ]
    for result in results:
        assert len(result["wavelength_nm"]) == 81
        assert np.all(np.isfinite(result["sky_w_m2_sr_per_bin"]))
    zenith, near_horizon = (results[i]["direct_w_m2_per_bin"] for i in (0, 5))
    assert near_horizon[14] / near_horizon[54] < zenith[14] / zenith[54]
    assert not any(results[-1]["direct_w_m2_per_bin"])
    stars = [star(1, 30), star(2, 8), star(3, -6)]
    mix = layered_visible_optics(radius, 0, layer, {"nitrogen": 1.}, stars, (0, .3, 1), {})
    assert mix["direct_w_m2_per_bin"] == pytest.approx(np.sum([
        s["direct_w_m2_per_bin"] for s in mix["stars"]
    ], axis=0))
    assert mix["sky_w_m2_sr_per_bin"] == pytest.approx(np.sum([
        s["sky_w_m2_sr_per_bin"] for s in mix["stars"]
    ], axis=0))
    vacuum = layered_visible_optics(radius, 0, [], {}, stars, (0, .3, 1), {})
    assert not any(vacuum["sky_w_m2_sr_per_bin"])
    assert vacuum["stars"][0]["direct_w_m2_per_bin"] == pytest.approx(
        vacuum["stars"][0]["incident_w_m2_per_bin"],
    )
    assert vacuum["stars"][2]["visible_disk_fraction"] == 0


def test_render_sky_view_uses_the_layered_spectral_radiance():
    radius = 6_371_000.
    orbit = 1.5e11
    star = OpticalStar("star-1", 3.828e26, 6.957e8, (0, orbit*.12, orbit))
    layers = [{"z_m": 1000.*i, "P_Pa": 101325*np.exp(-i/8), "T_K": 280} for i in range(32)]
    x, y = 7, 20
    azimuth = (x+.5)*2*pi/64
    elevation = (2*(y+.5)/32-1)**2*pi/2
    direction = (cos(elevation)*sin(azimuth), sin(elevation), cos(elevation)*cos(azimuth))
    model = layered_visible_optics(
        radius, 10, layers, {"nitrogen": 1.}, [star], direction, {}, include_sky_view=True,
    )
    grid = np.array(model["sky_view"]["linear_srgb"]).reshape(32, 64, 3)
    assert model["sky_view"]["size"] == [64, 32]
    assert grid[y, x] == pytest.approx(model["directional_sky_color"]["linear_srgb"], rel=.004)
    assert not np.allclose(grid[y, x], grid[y, x+32])
    vacuum = layered_visible_optics(
        radius, 10, [], {}, [star], direction, {}, include_sky_view=True,
    )
    assert not any(vacuum["sky_view"]["linear_srgb"])


def test_v2_checkpoint_retains_solver_state_and_checks_driver(tmp_path):
    from threebody.physics.environment.integrated_v2_checkpoint import (
        load_checkpoint,
        save_checkpoint,
    )

    engine = EnvironmentV2([Species("N2", .028, {"N": 2})], [0, 100, 300])
    gas = np.zeros((2, 4, 2, 1))
    gas[0, 0, 0, 0] = 9.
    initial = engine.initialize(gas)
    first, _ = engine.advance(initial, setting(), 4., max_step_s=1.)
    path = tmp_path / "environment.npz"
    digest = save_checkpoint(path, engine, first, SOURCE)
    restored = load_checkpoint(path, engine, SOURCE, expected_sha256=digest)
    next_step, _ = engine.advance(first, setting(), 3., max_step_s=1.)
    resumed, _ = engine.advance(restored, setting(), 3., max_step_s=1.)
    for name in ("gas", "condensate", "deposited", "heat_j_m2"):
        np.testing.assert_array_equal(getattr(next_step, name), getattr(resumed, name))
    assert next_step.time_s == resumed.time_s == 7.
    with pytest.raises(ValueError, match="identity"):
        load_checkpoint(path, engine, "1" * 64, expected_sha256=digest)
    with np.load(path, allow_pickle=False) as snapshot:
        arrays = dict(snapshot)
    arrays["gas"][0, 0, 0, 0] += 1
    np.savez(path, **arrays)
    with pytest.raises(ValueError, match="field hash"):
        load_checkpoint(path, engine, SOURCE, expected_sha256=digest)


def test_v2_archive_resumes_only_the_frozen_schedule(tmp_path):
    from threebody.physics.environment.integrated_v2_archive import advance_archive

    engine = EnvironmentV2([Species("N2", .028, {"N": 2})], [0, 100, 300])
    gas = np.zeros((2, 4, 2, 1))
    gas[0, 0, 0, 0] = 9.
    initial = engine.initialize(gas)
    schedule = [(2., setting()), (3., setting(285.))]
    options = dict(max_step_s=1., forcing_source_sha256=SOURCE)
    uninterrupted, full = advance_archive(tmp_path / "full", engine, initial, schedule, **options)
    root = tmp_path / "resume"
    first, partial = advance_archive(root, engine, initial, schedule, limit=1, **options)
    assert first.time_s == 2. and len(partial["records"]) == 1
    resumed, completed = advance_archive(root, engine, initial, schedule, **options)
    assert resumed.time_s == uninterrupted.time_s == 5.
    np.testing.assert_array_equal(resumed.gas, uninterrupted.gas)
    assert completed["result_sha256"] == full["result_sha256"]
    altered = [schedule[0], (3., setting(286.))]
    with pytest.raises(ValueError, match="identity"):
        advance_archive(root, engine, initial, altered, **options)


def test_v2_resume_rejects_rehashed_inconsistent_input_descriptors(tmp_path):
    import json

    from threebody.common.json import sha256_json
    from threebody.physics.environment.integrated_v2_archive import advance_archive

    engine = EnvironmentV2([Species("N2", .028, {"N": 2})], [0, 100, 300])
    initial = engine.initialize(np.ones((2, 4, 2, 1)))
    schedule = [(2., setting())]
    options = dict(max_step_s=1., forcing_source_sha256=SOURCE)
    _, manifest = advance_archive(tmp_path, engine, initial, schedule, **options)
    manifest.pop("result_sha256")
    manifest["inputs"]["schedule"][0]["duration_s"] = 200.
    manifest["result_sha256"] = sha256_json(manifest)
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="identity"):
        advance_archive(tmp_path, engine, initial, schedule, **options)
