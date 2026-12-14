"""Guard P2310 procedural classifications and archive-backed deterministic windows."""

import json
import tarfile
from pathlib import Path
from threading import Thread
from types import SimpleNamespace
from urllib.parse import urlencode
from urllib.request import urlopen

import numpy as np

from threebody.physics.environment.procedural_priors import (
    liquid_candidates,
    volcanic_prior,
    weather_prior,
)
from threebody.web.server import create_console_server
from threebody.web.world_service import world_manifest, world_snapshot

ARCHIVE = (Path(__file__).resolve().parents[1] / "docs/development/p2310-evidence/gate1"
           / "worlds/D01-D11-archives.tar.gz")


def test_nonwater_uses_partial_pressure_and_table_domain():
    assert liquid_candidates(249, 0, {})["status"] == "VACUUM"
    for partial, status in [(100_000, "BELOW_PURE_SATURATION"),
                            (2_940_000, "CONDENSATION_PLAUSIBLE")]:
        result = liquid_candidates(249, 3_000_000, {"carbon_dioxide": partial})
        assert result["candidates"][0]["status"] == status
        assert result["surface_liquid_inventory_kg"] is None
    assert liquid_candidates(130, 1e5, {"methane": 1e5})["candidates"][0]["status"] == (
        "OUTSIDE_TEMPERATURE_DOMAIN"
    )


def test_weather_gates_moisture_and_responds_to_radiation():
    assert weather_prior(300, 0, 1, 10, 700, 0, 0)["status"] == "VACUUM"
    assert weather_prior(300, 1e5, None, 10, 700, 0, 0)["status"] == "UNAVAILABLE"
    assert weather_prior(300, 1e5, 0, 10, 700, 0, 0)["state"] == "CLEAR"
    assert weather_prior(300, 1e5, 1, 0, 700, 0, 0)["state"] == "CLEAR"
    assert weather_prior(300, 1e5, 1, 10, 0, .7, .3)["state"] == "CLEAR"
    assert weather_prior(300, 1e5, 1, 10, 700, .7, .3)["state"] == "RAIN_LIKE"
    assert weather_prior(260, 1e5, 1, 10, 700, 0, 0)["state"] == "SNOW_LIKE"


def test_volcanic_probability_uses_tide_and_spin():
    config = SimpleNamespace(planet_radius_m=6e6, surface_gravity_m_s2=10, rotation_rate_rad_s=0)
    positions = np.eye(3) * [1e9, 1e11, 1e11]
    masses = np.full(3, 2e30)
    up = np.array([1, 0, 0])

    def evaluate(locations, temp=500, *, cryo=False):
        return volcanic_prior(temp, 0., up, config, masses, locations, .015, cryo=cryo)

    assert evaluate(positions)["probability"] > evaluate(positions * 2)["probability"]
    stationary = evaluate(positions)
    config.rotation_rate_rad_s = 1e-4
    assert evaluate(positions)["probability"] > stationary["probability"]
    assert evaluate(positions, 150)["probability"] == 0
    assert evaluate(positions, 140, cryo=True)["selected"]
    assert evaluate(positions / 100)["status"] == "OUTSIDE_LINEAR_TIDE_DOMAIN"


def test_archived_world_snapshot_has_stable_procedural_windows(tmp_path):
    with tarfile.open(ARCHIVE) as archive:
        archive.extractall(tmp_path, filter="data")
    run = "p2310-d01-r-6a10c0aad6ac6254"
    manifest = world_manifest(tmp_path, run)
    start = manifest["scientific_time_range"]["start_s"]
    assert manifest["procedural_environment_resource"]["uri"].endswith("/snapshot")
    first = world_snapshot(tmp_path, run, start + 4, 1, 1)
    later = world_snapshot(tmp_path, run, start + 20, 1, 1)
    for key in ("water_weather", "volcanic_vent"):
        assert first["procedural_environment"][key] == later["procedural_environment"][key]
    assert first["procedural_environment"]["source"]["environment_sha256"] == (
        manifest["environment_sha256"]
    )
    assert first["liquids"]["nonwater"] == "UNAVAILABLE"
    with create_console_server(tmp_path, port=0) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            uri = f"http://127.0.0.1:{server.server_port}/api/v1/environment/{run}/point"
            query = urlencode({"t_s": start + 4, "latitude_deg": 1, "longitude_deg": 1})
            with urlopen(f"{uri}?{query}", timeout=10) as response:
                point = json.load(response)
            assert point["procedural_environment"] == first["procedural_environment"]
        finally:
            server.shutdown()
            thread.join()


def test_cold_rock_visual_prior_matches_archived_revision(tmp_path):
    from threebody.common.json import sha256_json

    evidence = ARCHIVE.parents[2] / "gate5/cold-rock"
    with tarfile.open(evidence / "D01-basin-D10-archives.tar.gz") as archive:
        archive.extractall(tmp_path, filter="data")
    fixture = json.loads((evidence / "D10-manifest.json").read_text())
    run = fixture["run_id"]
    manifest = world_manifest(tmp_path, run)
    prior = manifest["rock_distribution_prior"]
    snapshot = world_snapshot(tmp_path, run, 0., 0., 0.)
    assert prior == snapshot["terrain"]["rock_distribution_prior"]
    assert prior == fixture["rock_distribution_prior"]
    assert prior["definition_sha256"][:16] == manifest["revision_id"]
    assert prior["terrain_sha256"] == manifest["terrain_contract_sha256"]
    assert prior["source_sha256"] == sha256_json(
        {k: v for k, v in prior.items() if k != "source_sha256"}
    )
    assert manifest["unavailable_features"]["rock_distribution"] == "NO_ARCHIVED_ROCK_DISTRIBUTION"
