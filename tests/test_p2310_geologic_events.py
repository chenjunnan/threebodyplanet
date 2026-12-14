"""Finite prescribed geology budgets. Inputs below are solver fixtures."""

import pytest

from threebody.physics.environment.geologic_events import GeologicEvent, geologic_event_budget


def event(medium="VACUUM", **overrides):
    return GeologicEvent.model_validate({
        "event_id": "cryogenic-fixture", "landform_id": "V09", "state": "cryogenic",
        "latitude_deg": 10., "longitude_deg": -20., "start_s": 10., "end_s": 25.,
        "mass_flux_by_species_kg_s": {"H2O": 5.}, "heat_flux_w": 200.,
        "medium": medium, "solid_particle_radius_m": .001, "solid_particle_species": ("H2O",),
        "rate_source_sha256": "1" * 64,
        "preconditions": dict.fromkeys(("versioned_geology_prior", "compatible_material",
                                        "finite_energy_and_inventory", "release_path",
                                        "subsurface_volatile_liquid"), "PASS"),
        **overrides,
    })


@pytest.mark.parametrize(("inventory", "energy", "seconds"), [(20., 5000., 4.), (50., 600., 3.)])
def test_release_conserves_species_and_energy_in_both_media(inventory, energy, seconds):
    for medium, plume in (("VACUUM", "BALLISTIC_PARTICLE_SOURCE"),
                          ("CONTINUUM", "ATMOSPHERIC_PARTICLE_SOURCE")):
        result = geologic_event_budget(event(medium), {"H2O": inventory}, energy)
        assert result["active_duration_s"] == seconds
        assert result["released_kg"]["H2O"] == 5 * seconds
        assert result["remaining_kg"]["H2O"] + result["released_kg"]["H2O"] == inventory
        assert result["remaining_energy_j"] + result["released_energy_j"] == energy
        assert result["particle_source_status"] == plume


def test_no_release_for_missing_precondition_or_source():
    incomplete = geologic_event_budget(event(preconditions={}), {"H2O": 50.}, 600.)
    unbound = geologic_event_budget(event(), {"CH4": 50.}, 600.)
    for result in (incomplete, unbound):
        assert result["quality"] == "UNAVAILABLE"
        assert not any(result["released_kg"].values())
        assert result["released_energy_j"] == 0
    with pytest.raises(ValueError, match="energy flux"):
        event(heat_flux_w=0.)
