"""Measured binary phase conditions and finite, connected basin storage."""

import numpy as np
import pytest

from threebody.physics.environment.lake_basin import connected_lake_basin
from threebody.physics.environment.liquid_properties import liquid_capabilities
from threebody.physics.environment.methane_nitrogen import (
    flash,
    measured_liquid_density,
    screen_binary_vapor,
    tie_line,
)


def test_measured_tie_line_and_interpolated_conditions():
    result = tie_line(100., 296000.)
    assert result["quality"] == "MEASURED_TIE_LINE"
    assert result["liquid_nitrogen_mole_fraction"] == pytest.approx(.2397)
    assert result["vapor_nitrogen_mole_fraction"] == pytest.approx(.8907)
    interpolated = tie_line(97.5, 296000.)
    assert interpolated["quality"] == "INTERPOLATED_TIE_LINE"
    assert .2397 < interpolated["liquid_nitrogen_mole_fraction"] < .4249
    assert .8907 < interpolated["vapor_nitrogen_mole_fraction"] < .9460
    assert interpolated["source_sha256"] == result["source_sha256"]
    capabilities = liquid_capabilities()
    assert capabilities["mixture_references"][0]["source_sha256"] == result["source_sha256"]
    methane = next(row for row in capabilities["liquids"] if row["formula"] == "CH4")
    assert methane["production_status"] == "UNAVAILABLE"


@pytest.mark.parametrize(("inventory", "phase"), [((70., 30.), "VAPOR_LIQUID"),
                                                 ((3., 97.), "VAPOR"),
                                                 ((90., 10.), "LIQUID"),
                                                 ((0., 0.), "EMPTY")])
def test_flash_conserves_methane_and_nitrogen_at_a_measured_tie_line(inventory, phase):
    result = flash(100., 296000., *inventory)
    assert result["phase"] == phase
    gas, liquid = np.asarray(result["gas_mol"]), np.asarray(result["liquid_mol"])
    assert gas + liquid == pytest.approx(inventory)
    assert np.min(gas) >= 0 and np.min(liquid) >= 0
    # Per-species closure also closes all carbon, hydrogen and nitrogen atoms.
    atoms = np.array([[1, 4, 0], [0, 0, 2]])
    assert (gas + liquid) @ atoms == pytest.approx(inventory @ atoms)
    if phase == "VAPOR_LIQUID":
        assert gas[1]/gas.sum() == pytest.approx(.8907)
        assert liquid[1]/liquid.sum() == pytest.approx(.2397)


def test_candidate_conditions_outside_binary_envelope_produce_no_phase_assignment():
    result = flash(100., 150000., 5., 95.)
    assert result["quality"] == "UNAVAILABLE"
    assert result["reason"] == "OUTSIDE_MEASURED_BINARY_PRESSURE"
    assert result["phase"] is result["liquid_mol"] is result["gas_mol"] is None
    assert tie_line(94., 296000.)["reason"] == "OUTSIDE_MEASURED_TEMPERATURE"
    assert tie_line(103., 330000.)["reason"] == "OUTSIDE_MEASURED_BINARY_PRESSURE"
    with pytest.raises(ValueError):
        flash(100., 296000., -1., 3.)


def test_low_pressure_eos_diagnoses_dry_boundary_and_unsupported_samples():
    baseline = screen_binary_vapor([95., 100., 118.], [150000.]*3, .95)
    assert (baseline["undersaturated"], baseline["out_of_domain"]) == (2, 1)
    assert baseline["near_boundary"] == baseline["supersaturated"] == 0
    assert baseline["dew_methane_mole_fraction_range"] == pytest.approx([.12432, .22354], abs=2e-5)
    assert screen_binary_vapor([100.], [150000.], .78)["near_boundary"] == 1
    assert screen_binary_vapor([100.], [150000.], .65)["supersaturated"] == 1
    assert screen_binary_vapor([100.], [170000.], .95)["dew_methane_mole_fraction_range"] is None
    with pytest.raises(ValueError):
        screen_binary_vapor([100., 94.], [150000.], .95)
    with pytest.raises(ValueError):
        screen_binary_vapor([100.], [150000.], 1.1)
    reference = liquid_capabilities()["mixture_references"][1]
    assert reference["source_sha256"] == baseline["source_sha256"]
    assert reference["density_status"] == "NOT_VALIDATED_FOR_LAKE_VOLUME"


def test_finite_basin_never_wets_neighbor_before_the_spill_saddle():
    floor = np.full((5, 7), 10.)
    floor[2] = [10., 0., 1., 4., -2., -3., 10.]
    area = np.full(floor.shape, 2.)
    basin = connected_lake_basin(floor, area, (2, 1))
    assert basin is not None
    assert basin.sill_m == 4. and basin.capacity_m3 == 14.
    empty, partial, excess = (basin.retain(amount) for amount in (0., 6., 20.))
    assert empty.level_m is None and not np.any(empty.wet)
    assert partial.level_m == 2. and partial.spilled_m3 == 0.
    assert partial.wet.sum() == 2 and not np.any(partial.wet[:, 3:])
    assert excess.level_m == 4. and excess.spilled_m3 == 6.
    assert excess.retained_m3 + excess.spilled_m3 == 20.
    assert ((excess.level_m-floor[excess.wet])*area[excess.wet]).sum() == excess.retained_m3


def test_open_or_disconnected_grid_does_not_create_a_lake():
    floor = np.zeros((3, 3))
    area = np.ones_like(floor)
    assert connected_lake_basin(floor, area, (1, 1)) is None
    floor[1, 1] = 1.
    with pytest.raises(ValueError, match="minimum"):
        connected_lake_basin(floor, area, (1, 1))
    with pytest.raises(ValueError, match="inside"):
        connected_lake_basin(floor, area, (0, 0))


def test_binary_density_reference_matches_only_the_liquid_measurement():
    measurement = measured_liquid_density(92., 159100., 1 - .884)
    assert measurement["quality"] == "MEASURED_LIQUID_DENSITY"
    assert measurement["density_kg_m3"] == 451.
    assert measurement["expanded_uncertainty_kg_m3"] == .7
    reference = next(row for row in liquid_capabilities()["mixture_references"]
                     if row["model"] == measurement["model"])
    assert reference["status"] == "REFERENCE_ONLY"
    assert reference["source_sha256"] == measurement["source_sha256"]
    for state in [(92.01, 159100., .116), (92., 159101., .116), (92., 159100., .115),
                  (100., 150000., .05)]:
        result = measured_liquid_density(*state)
        assert result["quality"] == "UNAVAILABLE"
        assert result["density_kg_m3"] is None
    with pytest.raises(ValueError, match="invalid binary liquid state"):
        measured_liquid_density(92., 159100., float("nan"))


def test_finite_mass_inventory_closes_while_density_controls_fill_and_spill():
    floor = np.full((5, 7), 10.)
    floor[2] = [10., 0., 1., 4., -2., -3., 10.]
    basin = connected_lake_basin(floor, np.full(floor.shape, 2.), (2, 1))
    assert basin is not None
    density = measured_liquid_density(92., 159100., .116)["density_kg_m3"]
    dry, partial, full = (basin.retain_mass(mass, density) for mass in (0., 2706., 9020.))
    assert dry.fill.level_m is None and not dry.fill.wet.any()
    assert partial.fill.level_m == 2. and partial.spilled_kg == 0.
    assert full.fill.level_m == basin.sill_m
    assert full.retained_kg == 6314. and full.spilled_kg == 2706.
    assert full.fill.wet.sum() == 2
    assert full.fill.spilled_m3 * density == full.spilled_kg
    assert full.retained_kg + full.spilled_kg == 9020.
    for mass, bad_density in [(-1., density), (1., 0.), (1., float("inf")),
                              (float("nan"), density)]:
        with pytest.raises(ValueError):
            basin.retain_mass(mass, bad_density)
