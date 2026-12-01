"""Limiting cases and conservation/provenance tests for parameter experiments."""
from __future__ import annotations

import math
import runpy
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError
from test_m72_dynamic_environment import config as environment_config

from threebody.physics.environment.forcing import M5AOrbitForcing
from threebody.physics.environment.solver import solve_environment
from threebody.physics.environment.zonal_models import (
    ZonalDynamicEnvironmentConfig,
    sample_planet_material_profile,
)
from threebody.physics.environment.zonal_solver import solve_zonal_environment
from threebody.physics.longrun.runner import start_long_run
from threebody.web.planet_scenarios import (
    DIRECT_STAR_DISPLAY_FLOOR_W_M2,
    SIGMA,
    PlanetScenario,
    _air_mass,
    _atmospheric_optics,
    _direct_disc_visibility,
    _stellar_disk_transmission,
    build_scenario,
    daily_mean_flux,
    environment_terrain_height,
    environment_terrain_model,
    equilibrium_temperature,
    temperature_seeded_composition,
    terrain_height,
    terrain_modes,
    water_phase_proxy,
)
from threebody.web.worldsets import simulation_settings


def test_grey_equilibrium_and_core_energy_balance():
    scenario = PlanetScenario(t_s=0., conductivity_w_m_k=0.)
    absorbed = 1361*.7/4
    temperature = equilibrium_temperature(absorbed, scenario)
    assert temperature == pytest.approx((absorbed/SIGMA)**.25, rel=1e-12)
    core = scenario.model_copy(update={'conductivity_w_m_k': 3.})
    temperature_core = equilibrium_temperature(absorbed, core)
    assert temperature_core > temperature
    assert SIGMA*temperature_core**4 == pytest.approx(
        absorbed+3/core.mantle_thickness_m*(core.core_temperature_k-temperature_core), rel=1e-12)
    thick = scenario.model_copy(update={'optical_depth': 2.})
    assert equilibrium_temperature(absorbed, thick) > temperature


def test_diurnal_flux_global_energy_and_polar_limits():
    # Equal-area quadrature must reproduce S/4 for any declination.
    lat = np.arcsin(-1+(2*np.arange(20000)+1)/20000)
    for declination in (0., .4, math.pi/2):
        mean = np.mean([daily_mean_flux(float(p), 1361., declination) for p in lat])
        assert mean == pytest.approx(1361/4, rel=2e-6)
    assert daily_mean_flux(-math.pi/2, 1361., math.pi/2) == 0
    assert daily_mean_flux(math.pi/2, 1361., math.pi/2) == pytest.approx(1361.)


def test_terrain_seed_reproducibility_and_poles():
    normals = np.eye(3)
    a = terrain_height(normals, 42, 6000.)
    assert np.array_equal(a, terrain_height(normals, 42, 6000.))
    assert not np.array_equal(a, terrain_height(normals, 43, 6000.))
    assert np.max(np.abs(a)) <= 6000
    assert np.allclose(2*a, terrain_height(normals, 42, 12000.))


def test_environment_morphology_has_plains_ridges_faults_and_driver_response():
    temperate = environment_terrain_model(
        42, reference_temperature_k=288.0, reference_pressure_pa=101325.0,
        rotation_parameter_q=.001, surface_water_mass_fraction=.001,
    )
    hostile = environment_terrain_model(
        42, reference_temperature_k=800.0, reference_pressure_pa=100.0,
        rotation_parameter_q=.08, surface_water_mass_fraction=0.0,
    )
    assert temperate == environment_terrain_model(
        42, reference_temperature_k=288.0, reference_pressure_pa=101325.0,
        rotation_parameter_q=.001, surface_water_mass_fraction=.001,
    )
    assert temperate['drivers']['erosion_index'] > hostile['drivers']['erosion_index']
    assert hostile['drivers']['fracture_index'] > temperate['drivers']['fracture_index']
    assert temperate['plains'] and temperate['ridges'] and temperate['faults']
    assert 'NOT_TECTONIC_INFERENCE' in temperate['semantics']

    latitudes = np.arcsin(-1 + (2*np.arange(90)+1)/90)
    longitudes = -math.pi + (2*np.arange(180)+1)*math.pi/180
    lat, lon = np.meshgrid(latitudes, longitudes, indexing='ij')
    normals = np.stack([
        np.cos(lat)*np.cos(lon), np.cos(lat)*np.sin(lon), np.sin(lat)
    ], axis=-1)
    heights = environment_terrain_height(
        normals, terrain_modes(42), hostile, 18000.0, .72
    )
    assert np.all(np.isfinite(heights))
    assert np.max(np.abs(heights)) <= 18000.0
    # Adjacent two-degree samples include kilometre-scale scarps/canyons while
    # the full distribution retains broad low-gradient terrain.
    neighbour_steps = np.abs(np.diff(heights, axis=1))
    assert np.percentile(neighbour_steps, 99) > 1000.0
    assert np.percentile(neighbour_steps, 25) < 300.0


def test_three_band_atmosphere_and_air_mass_limits():
    composition = {"nitrogen": .78, "oxygen": .21, "carbon_dioxide": .0004,
                   "argon": .0093, "water_vapor": .0003}
    optics = _atmospheric_optics(101325., composition)
    assert optics["optical_depth_rgb"][2] > optics["optical_depth_rgb"][1] > (
        optics["optical_depth_rgb"][0]
    )
    assert _air_mass(math.pi/2) == pytest.approx(1., rel=5e-4)
    assert _air_mass(0.) > 30
    assert _air_mass(-.01) is None
    assert _atmospheric_optics(0., composition)["model"] == "vacuum"
    # Condensation is controlled by water partial pressure, not total dry-air
    # pressure or a fixed boiling-temperature threshold.
    assert water_phase_proxy(250.0, 1.0) == 'steam_atmosphere'
    assert water_phase_proxy(250.0, 100.0) == 'ice'
    assert water_phase_proxy(300.0, 1.0e3) == 'steam_atmosphere'
    assert water_phase_proxy(300.0, 1.0e4) == 'liquid_possible'
    assert water_phase_proxy(673.0, 1.0e6) == 'steam_atmosphere'
    assert water_phase_proxy(673.0, 30.0e6) == 'supercritical_water_envelope'
    with pytest.raises(ValueError):
        water_phase_proxy(300.0, -1.0)


def test_temperature_seeded_extended_gases_are_reproducible_and_phase_weighted():
    cold, cold_meta = temperature_seeded_composition(42, 180.0)
    hot, hot_meta = temperature_seeded_composition(42, 700.0)
    assert cold == temperature_seeded_composition(42, 180.0)[0]
    assert set(hot) == {
        'nitrogen', 'oxygen', 'carbon_dioxide', 'nitrogen_dioxide', 'methane',
        'sulfur_dioxide', 'water_vapor', 'hydrogen', 'helium', 'ammonia', 'argon',
    }
    assert sum(cold.values()) == pytest.approx(1.0)
    assert sum(hot.values()) == pytest.approx(1.0)
    assert cold_meta['gas_availability_weight']['water_vapor'] < 1e-4
    assert hot_meta['gas_availability_weight']['water_vapor'] > .99
    assert cold != hot
    assert 'NOT_CHEMICAL_EQUILIBRIUM' in hot_meta['semantics']


def test_column_density_optics_uses_thickness_density_and_gas_absorption():
    base = {gas: 0.0 for gas in (
        'nitrogen', 'oxygen', 'carbon_dioxide', 'nitrogen_dioxide', 'methane',
        'sulfur_dioxide', 'water_vapor', 'hydrogen', 'helium', 'ammonia', 'argon',
    )}
    base.update(nitrogen=.79, oxygen=.21)
    clear = _atmospheric_optics(101325.0, base)
    polluted_composition = dict(base)
    polluted_composition['nitrogen'] -= 1e-6
    polluted_composition['nitrogen_dioxide'] = 1e-6
    polluted = _atmospheric_optics(101325.0, polluted_composition)
    assert clear['model'] == 'column_density_three_band_optics_v2'
    assert clear['scale_height_m'] > 7000
    assert clear['effective_thickness_99_9_percent_m'] == pytest.approx(
        clear['scale_height_m']*math.log(1000)
    )
    assert clear['surface_number_density_m3'] > 2e25
    assert clear['optical_depth_rgb'][2] > clear['optical_depth_rgb'][0]
    assert polluted['absorption_optical_depth_rgb'][2] > (
        clear['absorption_optical_depth_rgb'][2]+1.0
    )


def test_finite_stellar_disc_crosses_horizon_continuously():
    radius = math.radians(5.0)
    fraction, transmission = _stellar_disk_transmission(0.0, radius, [0.0]*3)
    assert fraction == pytest.approx(.5)
    assert transmission == pytest.approx([.5]*3)
    assert _stellar_disk_transmission(-radius, radius, [0.0]*3)[0] == 0.0
    assert _stellar_disk_transmission(radius, radius, [0.0]*3)[0] == 1.0
    partial, attenuated = _stellar_disk_transmission(
        -radius/2, radius, [.02, .04, .08]
    )
    assert 0.0 < partial < .5
    assert 0.0 < attenuated[2] < attenuated[1] < attenuated[0] < partial
    assert _direct_disc_visibility(0.0, 1.0) == 'BELOW_GEOMETRIC_HORIZON'
    assert _direct_disc_visibility(.5, DIRECT_STAR_DISPLAY_FLOOR_W_M2/2) == (
        'ATMOSPHERIC_EXTINCTION_BELOW_DISPLAY_FLOOR'
    )
    assert _direct_disc_visibility(.5, DIRECT_STAR_DISPLAY_FLOOR_W_M2) == (
        'VISIBLE_DIRECT_DISC'
    )


def test_scenario_rejects_unphysical_or_unknown_inputs():
    for extra in ({'oxygen_mole_fraction': .8, 'water_vapor_mole_fraction': .3},
                  {'rotation_axis': (1., 1., 1.)}, {'albedo': float('nan')},
                  {'hazard_rates_per_year': {'unknown': .1}}, {'fake_oxygen': True}):
        with pytest.raises(ValidationError):
            PlanetScenario(t_s=0., **extra)


@pytest.fixture
def planet_archive(tmp_path):
    initial = runpy.run_path(str(Path(__file__).parents[1]/'scripts/m6_five_year_acceptance.py'))[
        'initial_world']()
    path = tmp_path/'planet-source'
    start_long_run(initial, simulation_settings(60., 10.), path, run_id='planet-source')
    return path


def test_verified_scenario_water_mass_pressure_sky_and_unknown_hazards(planet_archive):
    params = PlanetScenario(t_s=60., rotation_axis=(0., 0., 1.),
                            rotation_rate_rad_s=2*math.pi/86400,
                            hazard_rates_per_year={'r12-c24': .1},
                            hazard_definition='test event in region')
    first = build_scenario(planet_archive, params)
    second = build_scenario(planet_archive, params)
    assert first == second
    assert first['source']['t_s'] == 60
    assert len(first['source']['sample_sha256']) == 64
    assert first['pressure_pa'] == pytest.approx(101000., rel=.02)
    assert first['oxygen_partial_pressure_pa'] == 0
    region = next(r for r in first['regions'] if r['id'] == 'r12-c24')
    assert region['conditional_hazard_probability'] == pytest.approx(-math.expm1(-.1))
    assert first['regions'][0]['conditional_hazard_probability'] is None
    water = first['water_volume_diagnostic']
    assert water['method'] == 'equal_area_192x384_basin_fill'
    assert water['represented_volume_m3'] == pytest.approx(
        first['water_inventory']['remaining_surface_water_kg']/1000, rel=1e-10
    )
    assert abs(water['relative_residual']) < 1e-10
    assert all(-90 <= s['altitude_deg'] <= 90 for s in first['sky'])
    assert all(0 <= s['azimuth_deg'] < 360 for s in first['sky'])
    assert len(first['sky']) == 3
    assert first['schema_version'] == 'planet-exploration-v9'
    assert first['terrain_model']['model'] == 'environment_morphology_proxy_v2'
    assert first['terrain_model'] == build_scenario(
        planet_archive, params.model_copy(update={'t_s': 50.0})
    )['terrain_model']
    assert len(first['contour_levels_m']) == 10
    assert first['observer_location'] == {'latitude_deg': 0.0, 'longitude_deg': 0.0}
    assert first['visualization']['semantics'] == 'DISPLAY_ONLY_NOT_USED_BY_PHYSICS'
    assert first['visualization']['minimum_point_source_psf_px'] == 5
    inventory = first['water_inventory']
    assert inventory['remaining_surface_water_kg'] + (
        inventory['transferred_to_atmosphere_kg']
    ) == pytest.approx(params.surface_water_kg)
    assert first['atmospheric_optics']['optical_depth_rgb'][2] > (
        first['atmospheric_optics']['optical_depth_rgb'][0]
    )
    optical = first['atmospheric_optics_v3']
    assert optical['model_id'] == 'atmospheric_optics_v3'
    assert optical['source']['sample_sha256'] == first['source']['sample_sha256']
    assert optical['source']['data_kind'] == 'PARAMETERIZED_SCENARIO'
    assert len(optical['wavelength_m']) == 81
    assert [star['id'] for star in optical['stars']] == [star['id'] for star in first['sky']]
    for new, old in zip(optical['stars'], first['sky'], strict=True):
        assert new['angular_radius_rad'] == pytest.approx(old['angular_radius_rad'])
    assert all(b['wind_speed_range_mps'] is not None for b in first['bands'])
    assert all(0 <= b['wind_speed_range_mps'][0] <= b['wind_speed_range_mps'][1]
               for b in first['bands'])
    doubled = build_scenario(planet_archive, params.model_copy(update={
        'atmosphere_mass_kg': params.atmosphere_mass_kg*2}))
    base_pressure = first['gravity_m_s2'] * params.atmosphere_mass_kg / (
        4*math.pi*first['radius_m']**2
    )
    assert doubled['pressure_pa'] - first['pressure_pa'] == pytest.approx(
        base_pressure, rel=1e-12
    )
    seeded = build_scenario(planet_archive, params.model_copy(update={
        'composition_mode': 'temperature_seeded_prior',
    }))
    assert seeded['atmospheric_composition_prior']['model'] == (
        'temperature_filtered_dirichlet_proxy_v1'
    )
    assert set(seeded['atmospheric_composition_mole_fraction']) == set(
        seeded['atmospheric_optics']['gas_optical_contributions']
    )
    vacuum = build_scenario(planet_archive, params.model_copy(update={
        'atmosphere_mass_kg': 0., 'surface_water_kg': 0.}))
    assert vacuum['scale_height_m'] is None
    assert all(r['geostrophic_scale_mps'] is None for r in vacuum['regions'])
    assert all(r['wind_speed_range_mps'] is None for r in vacuum['regions'])
    assert all(r['water_depth_m'] == 0 for r in vacuum['regions'])
    assert vacuum['has_surface_water'] is False
    assert vacuum['atmospheric_optics_v3']['sky']['display_srgb'] == [0, 0, 0]
    with pytest.raises(ValueError, match='exact committed'):
        build_scenario(planet_archive, params.model_copy(update={'t_s': 61.}))
    with pytest.raises(ValueError, match='rotation'):
        build_scenario(planet_archive, params.model_copy(update={'rotation_rate_rad_s': 1.}))


def test_supercritical_global_temperature_moves_surface_water_into_atmosphere(
    planet_archive,
):
    hot = build_scenario(planet_archive, PlanetScenario(
        t_s=60.0, rotation_axis=(0.0, 0.0, 1.0),
        rotation_rate_rad_s=2*math.pi/86400, optical_depth=20.0,
        emissivity=0.1,
    ))
    inventory = hot['water_inventory']
    assert inventory['global_equal_area_temperature_proxy_k'] > 647.096
    assert inventory['remaining_surface_water_kg'] == 0.0
    assert inventory['transferred_to_atmosphere_kg'] == 1.4e21
    assert inventory['state'] == 'SUPERCRITICAL_WATER_ENVELOPE'
    assert hot['has_surface_water'] is False
    assert hot['water_surface_visible'] is False
    assert all(region['water_depth_m'] == 0.0 for region in hot['regions'])
    assert hot['water_vapor_partial_pressure_pa'] > 22.064e6
    assert hot['atmospheric_optics']['validity'].startswith('QUALITATIVE_ONLY')
    extinct = [star for star in hot['sky'] if star['above_geometric_horizon']
               and not star['display_direct_disc']]
    assert extinct
    assert all(star['direct_disc_visibility'] ==
               'ATMOSPHERIC_EXTINCTION_BELOW_DISPLAY_FLOOR' for star in extinct)


def test_read_only_scenario_http_and_validation(planet_archive):
    from test_m5b_readonly_web import _request, _server

    raw = PlanetScenario(t_s=60., rotation_axis=(0., 0., 1.),
                         rotation_rate_rad_s=2*math.pi/86400).model_dump(mode='json')
    before = (planet_archive/'initial_state.json').read_bytes()
    with _server(planet_archive.parent) as base:
        url = base+'/api/v1/planet-scenarios'
        code, _, body = _request(url, method='POST', payload={
            'run_id': 'planet-source', 'parameters': raw})
        assert code == 200
        assert body['source']['t_s'] == 60
        assert body['data_kind'] == 'PARAMETERIZED_SCENARIO'
        code, _, _ = _request(url, method='POST', payload={
            'run_id': 'planet-source', 'parameters': {**raw, 'albedo': 2.}})
        assert code == 422
        code, _, _ = _request(url, method='POST', payload={
            'run_id': '../planet-source', 'parameters': raw})
        assert code == 422
    assert (planet_archive/'initial_state.json').read_bytes() == before


def test_m72_real_three_star_forcing_from_verified_m5a(planet_archive):
    cfg = environment_config(max_step_s=2.0)
    forcing = M5AOrbitForcing.from_run(
        planet_archive, bond_albedo=cfg.bond_albedo,
        max_sample_interval_s=cfg.max_orbit_sample_interval_s,
    )
    exact = forcing.sample(10.0)
    between = forcing.sample(15.0)
    assert exact.interpolation == 'EXACT_SAMPLE'
    assert between.interpolation == 'LINEAR_FLUX'
    assert between.top_of_atmosphere_flux_w_m2 == pytest.approx(
        (forcing.sample(10.0).top_of_atmosphere_flux_w_m2+
         forcing.sample(20.0).top_of_atmosphere_flux_w_m2)/2
    )
    result = solve_environment(cfg, forcing, [0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0])
    assert result.forcing_kind == 'M5A_THREE_STAR_LINEAR_FLUX_V1'
    assert result.diagnostics.maximum_scaled_energy_residual < 1e-9
    zonal_config = ZonalDynamicEnvironmentConfig(
        latitude_band_count=12, planet_radius_m=cfg.planet_radius_m,
        emissivity=cfg.emissivity,
        internal_heat_flux_w_m2=cfg.internal_heat_flux_w_m2,
        surface=cfg.surface, shallow_rock=cfg.shallow_rock,
        ocean_mixed_layer=cfg.ocean_mixed_layer,
        surface_rock_exchange_w_m2_k=cfg.surface_rock_exchange_w_m2_k,
        surface_ocean_exchange_w_m2_k=cfg.surface_ocean_exchange_w_m2_k,
        meridional_interface_conductance_w_k=2.0e14,
        material_profile=sample_planet_material_profile(42),
        integrator=cfg.integrator,
    )
    zonal = solve_zonal_environment(
        zonal_config, forcing, [0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0]
    )
    assert zonal.forcing_kind == 'M5A_THREE_STAR_LINEAR_FLUX_V1'
    assert zonal.forcing_source_sha256 == result.forcing_source_sha256
    assert zonal.diagnostics.maximum_scaled_energy_residual < 1e-9
